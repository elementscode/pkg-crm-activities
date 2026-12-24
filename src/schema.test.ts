import { test, assert, equal, throws, db, uuidv7 } from "@elements/app";
import { findActivity, recordActivity } from "./activities";
import { ACTIVITY_KINDS, ActivityKind, OUTCOME_KINDS } from "./models";
import { offeredOutcomes } from "./outcomes";
import { ADA, note, record, setUp } from "./test-data";

/* Each test writes rows with SQL the functions would refuse, so what is
   checked is the database's own constraint or trigger. */

function refused(write: () => unknown, named: string): void {
  const err = throws(write);

  assert(String(err.message).includes(named), `expected ${named}, got ${err}`);
}

/* Runs the rules the database holds until commit now, as a commit would. */
function checkNow(): void {
  db.query`set constraints all immediate`;
}

function outcomeOf(kind: ActivityKind): string {
  return offeredOutcomes().find((each) => each.kind === kind)!.id;
}

/* An activity written with SQL, with one subject, and the id it was given. */
function rawActivity(kind: string = "note"): string {
  const id = uuidv7();

  db.query`
    insert into crmActivities.activities (
      id,
      kind,
      occurredAt,
      loggedByUserId,
      doneByUserId,
      subject
    ) values (
      ${id},
      ${kind},
      now(),
      ${ADA.id},
      ${ADA.id},
      'Raw'
    )
  `;

  db.query`
    insert into crmActivities.activitySubjects (
      activityId,
      subjectKind,
      subjectId
    ) values (
      ${id},
      'company',
      ${uuidv7()}
    )
  `;

  return id;
}

/*
 * Each column that holds one of a list of values: the column, its check
 * constraint under the name Postgres stores, which is the migration's name
 * in snake_case, and the TypeScript enum that is the list.
 */
const VALUE_COLUMNS = [
  {
    column: "crmActivities.outcomes.kind",
    constraint: "outcomes_kind_check",
    values: Object.values(ActivityKind) as string[],
  },
  {
    column: "crmActivities.activities.kind",
    constraint: "activities_kind_check",
    values: Object.values(ActivityKind) as string[],
  },
];

/*
 * The values each check constraint of the package's tables allows, by the
 * constraint's stored name, in the order the migration lists them. The
 * tables are named in the query, because Elements converts a name written
 * in the SQL and passes a ${} value as it is.
 */
function allowedValues(): Record<string, string[]> {
  const rows = db.query<{ name: string; definition: string }>`
    select
      held.conname as name,
      pg_get_constraintdef(held.oid) as definition
    from pg_constraint as held
    where
      held.contype = 'c'
      and held.conrelid in (
        'crmActivities.outcomes'::regclass,
        'crmActivities.activities'::regclass
      )
  `.all();

  const allowed: Record<string, string[]> = {};

  for (const row of rows) {
    allowed[row.name] = [...row.definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((found) => found[1]);
  }

  return allowed;
}

test("schema", () => {
  test("each check constraint allows exactly the values of its TypeScript enum", () => {
    const constraints = allowedValues();

    for (const each of VALUE_COLUMNS) {
      const allowed = constraints[each.constraint] ?? [];
      const where = `${each.column} (${each.constraint})`;

      for (const value of each.values) {
        equal(allowed.includes(value), true, `${where} does not allow "${value}", a value of the enum`);
      }

      for (const value of allowed) {
        equal(each.values.includes(value), true, `${where} allows "${value}", which the enum does not have`);
      }

      equal(allowed, each.values, `${where} lists its values in another order than the enum`);
    }
  });

  test("every activity kind is stored and read back as its enum member", () => {
    setUp();

    for (const kind of Object.values(ActivityKind)) {
      const written = recordActivity({
        kind,
        loggedByUserId: ADA.id,
        subject: `A ${kind}`,
        subjects: [record()],
      });

      equal(findActivity(written.id).kind, kind);
    }

    equal(Object.values(ActivityKind), [...ACTIVITY_KINDS, ActivityKind.System]);
  });

  test("a system entry has no duration and no outcome", () => {
    setUp();

    const id = rawActivity("system");

    refused(() => db.query`
      update crmActivities.activities
      set durationMinutes = 5
      where id = ${id}
    `, "activities_call_or_meeting");
  });

  test("a kind outside the list is refused by the database", () => {
    setUp();

    const id = rawActivity();

    refused(() => db.query`
      update crmActivities.activities
      set kind = 'fax'
      where id = ${id}
    `, "activities_kind_check");
  });

  test("the starting outcomes are of a call and of a meeting, each kind in places of its own from 1", () => {
    setUp();

    for (const kind of OUTCOME_KINDS) {
      const positions = offeredOutcomes().filter((each) => each.kind === kind).map((each) => each.position);

      assert(positions.length >= 3, `${kind} has outcomes`);
      equal(positions[0], 1);
      equal(new Set(positions).size, positions.length);
    }
  });

  test("an activity needs a subject of some text, and a body is text or null", () => {
    setUp();

    const id = rawActivity();

    refused(() => db.query`
      update crmActivities.activities
      set subject = '   '
      where id = ${id}
    `, "activities_subject_given");

    refused(() => db.query`
      update crmActivities.activities
      set body = ''
      where id = ${id}
    `, "activities_body_given");
  });

  test("a duration is from one minute to a day", () => {
    setUp();

    const id = rawActivity("call");

    for (const minutes of [0, -5, 1441]) {
      refused(() => db.query`
        update crmActivities.activities
        set durationMinutes = ${minutes}
        where id = ${id}
      `, "activities_duration");
    }
  });

  test("a note and an email have no duration and no outcome", () => {
    setUp();

    for (const kind of [ActivityKind.Note, ActivityKind.Email]) {
      const id = rawActivity(kind);

      refused(() => db.query`
        update crmActivities.activities
        set durationMinutes = 10
        where id = ${id}
      `, "activities_call_or_meeting");
    }
  });

  test("a call takes the outcome of a call and not of a meeting, and no outcome that does not exist", () => {
    setUp();

    const id = rawActivity("call");

    db.query`
      update crmActivities.activities
      set outcomeId = ${outcomeOf(ActivityKind.Call)}
      where id = ${id}
    `;

    refused(() => db.query`
      update crmActivities.activities
      set outcomeId = ${outcomeOf(ActivityKind.Meeting)}
      where id = ${id}
    `, "activities_outcome");

    refused(() => db.query`
      update crmActivities.activities
      set outcomeId = ${uuidv7()}
      where id = ${id}
    `, "activities_outcome");
  });

  test("an outcome an activity has cannot be deleted", () => {
    setUp();

    const id = rawActivity("call");
    const outcomeId = outcomeOf(ActivityKind.Call);

    db.query`
      update crmActivities.activities
      set outcomeId = ${outcomeId}
      where id = ${id}
    `;

    refused(() => db.query`
      delete from crmActivities.outcomes
      where id = ${outcomeId}
    `, "activities_outcome");
  });

  test("an outcome is of a call or a meeting, has a name, a place from 1, and a name its kind has once", () => {
    setUp();

    refused(() => db.query`
      insert into crmActivities.outcomes (kind, name, position)
      values ('note', 'Filed', 90)
    `, "outcomes_kind");

    refused(() => db.query`
      insert into crmActivities.outcomes (kind, name, position)
      values ('call', '  ', 90)
    `, "outcomes_name_given");

    refused(() => db.query`
      insert into crmActivities.outcomes (kind, name, position)
      values ('call', 'Busy', 0)
    `, "outcomes_position");

    refused(() => db.query`
      insert into crmActivities.outcomes (kind, name, position)
      values ('call', 'CONNECTED', 90)
    `, "outcomes_kind_name");

    // The same name is another outcome for a meeting.
    db.query`
      insert into crmActivities.outcomes (kind, name, position)
      values ('meeting', 'Connected', 90)
    `;
  });

  test("two outcomes of a kind cannot share a place when the transaction ends", () => {
    setUp();

    db.query`
      insert into crmActivities.outcomes (kind, name, position)
      values ('call', 'Busy', 1)
    `;

    refused(checkNow, "outcomes_kind_position");
  });

  test("the kind of a record is one lowercase word, and an activity names a record once", () => {
    setUp();

    const written = note(record());
    const other = uuidv7();

    for (const kind of ["Deal", "big deal", "9lives", ""]) {
      refused(() => db.query`
        insert into crmActivities.activitySubjects (activityId, subjectKind, subjectId)
        values (${written.id}, ${kind}, ${other})
      `, "activity_subjects_kind_form");
    }

    db.query`
      insert into crmActivities.activitySubjects (activityId, subjectKind, subjectId)
      values (${written.id}, 'deal', ${other})
    `;

    refused(() => db.query`
      insert into crmActivities.activitySubjects (activityId, subjectKind, subjectId)
      values (${written.id}, 'deal', ${other})
    `, "activity_subjects_once");
  });

  test("a subject row needs its activity, and goes when the activity is deleted", () => {
    setUp();

    refused(() => db.query`
      insert into crmActivities.activitySubjects (activityId, subjectKind, subjectId)
      values (${uuidv7()}, 'deal', ${uuidv7()})
    `, "activity_subjects_activity_id_fkey");

    const id = rawActivity();

    db.query`
      delete from crmActivities.activities
      where id = ${id}
    `;

    checkNow();
    equal(db.query`select 1 from crmActivities.activitySubjects where activityId = ${id}`.length, 0);
  });

  test("an activity about no record is refused when the transaction ends", () => {
    setUp();

    db.query`
      insert into crmActivities.activities (kind, occurredAt, loggedByUserId, doneByUserId, subject)
      values ('note', now(), ${ADA.id}, ${ADA.id}, 'About nothing')
    `;

    refused(checkNow, "is about no record");
  });

  test("the last subject of an activity cannot be taken away", () => {
    setUp();

    const id = rawActivity();

    checkNow();

    db.query`set constraints all deferred`;

    db.query`
      delete from crmActivities.activitySubjects
      where activityId = ${id}
    `;

    refused(checkNow, "is about no record");
  });

  test("the search column holds the words of the subject and the body", () => {
    setUp();

    const written = note(record(), { subject: "Warehouse rollout", body: "Forklift training in March" });

    const found = db.query<{ id: string }>`
      select a.id
      from crmActivities.activities a
      where
        a.id = ${written.id}
        and a.search @@ to_tsquery('simple', 'forklift & warehouse')
    `.all();

    equal(found.length, 1);
  });
});
