import { NotFoundError, Sql, ValidationError, db, sql } from "@elements/app";
import { isId, required, sentId } from "./checks";
import { authorize } from "./configure";
import {
  ActivityKind,
  CrmActivitiesAction,
  NewOutcome,
  Outcome,
  OutcomeWithUse,
  hasOutcome,
  kindName,
} from "./models";

/* The columns of an outcome, for a query that reads crmActivities.outcomes as `o`. */
function outcomeColumns(): Sql {
  return sql`
    o.id,
    o.createdAt,
    o.updatedAt,
    o.kind,
    o.name,
    o.position,
    o.archivedAt
  `;
}

/* Makes the writers of the outcomes take turns until the transaction ends,
   so two people who add or move outcomes at once never compute the same
   position. */
function lockOutcomes(): void {
  db.query`select pg_advisory_xact_lock(hashtextextended('crmActivities.outcomes', 0))`;
}

/* The kind of an outcome: a call or a meeting. */
function checkedOutcomeKind(kind: ActivityKind): ActivityKind {
  if (!hasOutcome(kind)) {
    throw new ValidationError("Only a call or a meeting has an outcome.");
  }

  return kind;
}

/* The stored row of an outcome. */
function readOutcome(id: string): Outcome {
  if (!isId(id)) {
    throw new NotFoundError("No outcome has that id.");
  }

  return db.query<Outcome>`
    select ${outcomeColumns()}
    from crmActivities.outcomes o
    where o.id = ${id}
  `.firstOrThrow("No outcome has that id.");
}

/* Where an outcome's kind stands in ActivityKind, for an order by: calls
   before meetings. The kind is text, which by itself sorts by its letters. */
function kindPlace(): Sql {
  return sql`arrayPosition(${Object.values(ActivityKind)}::text[], o.kind)`;
}

/* Refuses a name another outcome of the kind has, whatever its capitals. */
function refuseTakenName(kind: ActivityKind, name: string, exceptId: string | null): void {
  const taken = db.query<{ id: string; name: string }>`
    select
      o.id,
      o.name
    from crmActivities.outcomes o
    where
      o.kind = ${kind}
      and lower(o.name) = lower(${name})
  `.first();

  if (taken && taken.id !== exceptId) {
    throw new ValidationError(
      `There is already a ${kindName(kind).toLowerCase()} outcome named ${taken.name}.`,
    );
  }
}

/**
 * Every outcome with how many activities have it: calls before meetings,
 * the offered ones in the order of the list a person picks from, then the
 * ones no longer offered.
 *
 * @server
 */
export function listOutcomes(): OutcomeWithUse[] {
  return db.query<OutcomeWithUse>`
    select
      ${outcomeColumns()},
      (
        select count(*)
        from crmActivities.activities a
        where a.outcomeId = o.id
      )::int as activityCount
    from crmActivities.outcomes o
    order by
      ${kindPlace()},
      o.archivedAt is not null,
      o.position
  `.all();
}

/**
 * The outcomes a person picks from when logging, in the list's order.
 *
 * @server
 */
export function offeredOutcomes(): Outcome[] {
  return db.query<Outcome>`
    select ${outcomeColumns()}
    from crmActivities.outcomes o
    where o.archivedAt is null
    order by
      ${kindPlace()},
      o.position
  `.all();
}

/**
 * Adds an outcome at the end of the list of its kind, or with an id renames
 * it, with no access check, for an app's seed. A name another outcome of
 * the kind has is refused.
 *
 * @server
 */
export function recordOutcome(input: NewOutcome): Outcome {
  const name = required(input.name, "The name of an outcome");

  return db.tx(() => {
    lockOutcomes();

    if (input.id !== undefined) {
      const stored = readOutcome(input.id);

      refuseTakenName(stored.kind, name, stored.id);

      return db.query<Outcome>`
        update crmActivities.outcomes o
        set name = ${name}
        where o.id = ${stored.id}
        returning ${outcomeColumns()}
      `.firstOrThrow();
    }

    const kind = checkedOutcomeKind(input.kind);

    refuseTakenName(kind, name, null);

    return db.query<Outcome>`
      insert into crmActivities.outcomes as o (
        kind,
        name,
        position
      ) values (
        ${kind},
        ${name},
        (
          select coalesce(max(last.position), 0) + 1
          from crmActivities.outcomes last
          where last.kind = ${kind}
        )
      )
      returning ${outcomeColumns()}
    `.firstOrThrow();
  });
}

/**
 * Adds an outcome, or with an id renames it, and returns every outcome.
 *
 * @rpc
 */
export function saveOutcome(input: NewOutcome): OutcomeWithUse[] {
  // The id is read once, here, and a value that is not an id is refused
  // before the hook is asked. The outcome is stored with this value and
  // never with the one the browser sent.
  const id = input.id === undefined ? undefined : sentId(input.id, "No outcome has that id.");

  authorize(CrmActivitiesAction.ManageOutcomes);

  recordOutcome({ ...input, id });

  return listOutcomes();
}

/**
 * Takes an outcome off the list a person picks from, and returns every
 * outcome. An outcome no activity has is deleted. One that activities have
 * is kept for them and no longer offered.
 *
 * @rpc
 */
export function removeOutcome(id: string): OutcomeWithUse[] {
  const outcomeId = sentId(id, "No outcome has that id.");

  authorize(CrmActivitiesAction.ManageOutcomes);

  db.tx(() => {
    lockOutcomes();

    const stored = readOutcome(outcomeId);

    // The lock on the outcome waits for a writer that is giving it to an
    // activity. The count is a statement of its own, so it reads after the
    // wait and sees that activity.
    db.query`
      select o.id
      from crmActivities.outcomes o
      where o.id = ${stored.id}
      for update
    `;

    const used = db.query<{ count: number }>`
      select count(*)::int as count
      from crmActivities.activities a
      where a.outcomeId = ${stored.id}
    `.firstOrThrow();

    if (used.count === 0) {
      db.query`
        delete from crmActivities.outcomes o
        where o.id = ${stored.id}
      `;

      return;
    }

    db.query`
      update crmActivities.outcomes o
      set archivedAt = coalesce(o.archivedAt, now())
      where o.id = ${stored.id}
    `;
  });

  return listOutcomes();
}

/**
 * Offers an outcome again that was taken off the list, and returns every
 * outcome.
 *
 * @rpc
 */
export function restoreOutcome(id: string): OutcomeWithUse[] {
  const outcomeId = sentId(id, "No outcome has that id.");

  authorize(CrmActivitiesAction.ManageOutcomes);

  const stored = readOutcome(outcomeId);

  db.query`
    update crmActivities.outcomes o
    set archivedAt = null
    where o.id = ${stored.id}
  `;

  return listOutcomes();
}

/**
 * Moves an offered outcome one place up, with by -1, or down, with by 1, in
 * the list of its kind, and returns every outcome. The first outcome does
 * not move up and the last does not move down.
 *
 * @rpc
 */
export function moveOutcome(id: string, by: -1 | 1): OutcomeWithUse[] {
  const outcomeId = sentId(id, "No outcome has that id.");

  authorize(CrmActivitiesAction.ManageOutcomes);

  if (by !== -1 && by !== 1) {
    throw new ValidationError("An outcome moves one place up or one place down.");
  }

  db.tx(() => {
    lockOutcomes();

    const stored = readOutcome(outcomeId);
    const before = by === -1;

    const neighbor = db.query<{ id: string; position: number }>`
      select
        o.id,
        o.position
      from crmActivities.outcomes o
      where
        o.kind = ${stored.kind}
        and o.archivedAt is null
        and case when ${before} then o.position < ${stored.position} else o.position > ${stored.position} end
      order by case when ${before} then -o.position else o.position end
      limit 1
    `.first();

    if (!neighbor || stored.archivedAt !== null) {
      return;
    }

    // The two trade places. The rule that no two outcomes of a kind share a
    // place is checked at commit, when each has the other's.
    db.query`
      update crmActivities.outcomes o
      set position = case when o.id = ${stored.id} then ${neighbor.position}::int else ${stored.position}::int end
      where o.id in (${stored.id}, ${neighbor.id})
    `;
  });

  return listOutcomes();
}
