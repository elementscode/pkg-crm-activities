import { ForbiddenError, NotFoundError, Sql, ValidationError, db, sql, uuidv7 } from "@elements/app";
import {
  checkedDay,
  checkedId,
  checkedSubject,
  checkedSubjects,
  isId,
  required,
  sentDoer,
  sentId,
  sentOutcome,
  typed,
} from "./checks";
import { allowed, authorize, currentUser, requireUser, subjectLabels, userOptions } from "./configure";
import {
  Activity,
  ActivityChanges,
  ActivityFilter,
  ActivityKind,
  ActivityRow,
  CrmActivitiesAction,
  DayCount,
  KindCount,
  NewActivity,
  Paged,
  SubjectLabel,
  SubjectRef,
  UserCount,
  addDays,
  hasOutcome,
  isKind,
  isSystem,
  kindWord,
  sameSubject,
  subjectKey,
} from "./models";

/* How far past the server's clock a time may be and still be taken as now.
   A person's own clock can run a few minutes ahead. */
const CLOCK_SLACK = 5 * 60 * 1000;

/**
 * The time zone the app server's process runs in, by its IANA name. Every
 * query that turns an instant into a day or a time of day names it, so a
 * page shows the day the server's clock shows.
 *
 * @server
 */
export function serverZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The instant a day starts on the app server's clock.
 *
 * @server
 */
export function dayStart(day: string): Date {
  return new Date(`${day}T00:00:00`);
}

/**
 * The columns of an activity, for a query that reads
 * crmActivities.activities as `a`. subjects is every record the activity is
 * about, in one order.
 *
 * @server
 */
export function activityColumns(): Sql {
  return sql`
    a.id,
    a.createdAt,
    a.updatedAt,
    a.kind,
    a.occurredAt,
    a.loggedByUserId,
    a.doneByUserId,
    a.subject,
    a.body,
    a.durationMinutes,
    a.outcomeId,
    (
      select json_agg(
        json_build_object('kind', about.subjectKind, 'id', about.subjectId)
        order by about.subjectKind, about.subjectId
      )
      from crmActivities.activitySubjects about
      where about.activityId = a.id
    ) as subjects
  `;
}

/* The subject row a caller wants a certain id for: a live timeline's row
   has the id its browser made. */
export interface PinnedSubject {
  subject: SubjectRef;
  rowId: string;
}

/**
 * What a person logs, checked: one of the four kinds of the log form.
 *
 * @server
 */
export function loggedKind(kind: unknown): ActivityKind {
  if (!isKind(kind)) {
    throw new ValidationError("An activity is a call, a meeting, a note or an email.");
  }

  return kind;
}

/* What an activity is, checked: a kind a person logs, or a system entry. */
function checkedKind(kind: unknown): ActivityKind {
  return kind === ActivityKind.System ? kind : loggedKind(kind);
}

/**
 * Throws for a system entry. The app's code wrote it about something that
 * happened, so no change is made to it, by a person or by a function.
 *
 * @server
 */
export function refuseSystem(entry: { kind: ActivityKind }): void {
  if (isSystem(entry)) {
    throw new ValidationError("An update is written by the app and cannot be changed.");
  }
}

/* The clause that keeps what people logged and leaves the system entries out. */
function loggedByPeople(): Sql {
  return sql`a.kind <> ${ActivityKind.System}`;
}

/* When an activity happened: an instant that is not after now. */
function checkedOccurredAt(at: Date | undefined): Date {
  const now = Date.now();

  if (at === undefined) {
    return new Date(now);
  }

  const time = new Date(at).getTime();

  if (Number.isNaN(time)) {
    throw new ValidationError("When the activity happened must be a day and a time.");
  }

  if (time > now + CLOCK_SLACK) {
    throw new ValidationError("An activity is something that happened. Its time cannot be after now.");
  }

  return new Date(Math.min(time, now));
}

/* The duration of a call or a meeting in whole minutes, up to a day. */
function checkedDuration(kind: ActivityKind, minutes: number | null | undefined): number | null {
  if (minutes === null || minutes === undefined) {
    return null;
  }

  if (!hasOutcome(kind)) {
    throw new ValidationError("Only a call or a meeting has a duration.");
  }

  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new ValidationError("A duration is from 1 minute to 24 hours.");
  }

  return minutes;
}

/* The outcome of a call or a meeting: one of the outcomes of its kind. */
function checkedOutcome(kind: ActivityKind, outcomeId: string | null | undefined): string | null {
  if (outcomeId === null || outcomeId === undefined || outcomeId === "") {
    return null;
  }

  if (!hasOutcome(kind)) {
    throw new ValidationError("Only a call or a meeting has an outcome.");
  }

  // The outcome is held until the activity is written, so an admin who
  // removes it at the same moment waits and then finds it in use.
  const outcome = isId(outcomeId)
    ? db.query<{ kind: ActivityKind }>`
        select o.kind
        from crmActivities.outcomes o
        where o.id = ${outcomeId}
        for key share
      `.first()
    : undefined;

  if (!outcome || outcome.kind !== kind) {
    throw new ValidationError(`That is not an outcome of a ${kind}.`);
  }

  return outcomeId;
}

/* Writes one row for each record an activity is about. */
function insertSubjects(activityId: string, subjects: SubjectRef[], pinned?: PinnedSubject): void {
  const rowIds = subjects.map((subject) => {
    return pinned && sameSubject(pinned.subject, subject) ? pinned.rowId : uuidv7();
  });

  db.query`
    insert into crmActivities.activitySubjects (
      id,
      activityId,
      subjectKind,
      subjectId
    )
    select
      line.rowId,
      ${activityId},
      line.subjectKind,
      line.subjectId
    from unnest(
      ${rowIds}::uuid[],
      ${subjects.map((subject) => subject.kind)}::text[],
      ${subjects.map((subject) => subject.id)}::uuid[]
    ) as line (rowId, subjectKind, subjectId)
  `;
}

/**
 * One activity, or a NotFoundError.
 *
 * @server
 */
export function findActivity(id: string): Activity {
  if (!isId(id)) {
    throw new NotFoundError("No activity has that id.");
  }

  return db.query<Activity>`
    select ${activityColumns()}
    from crmActivities.activities a
    where a.id = ${id}
  `.firstOrThrow("No activity has that id.");
}

/**
 * Writes an activity with no access check and no current user, for an
 * app's own code: a seed, an import, or a job that logs an email the app
 * sent. With no occurredAt it happened now, and with no doneByUserId the
 * person who logged it did it. Every open timeline of a record it is about
 * shows it at once. It is the one function that writes a system entry: a
 * line such as "Moved to Proposal by Imogen", with the person who caused it
 * as loggedByUserId. A system entry is drawn quietly, is never changed, and
 * is left out of the counts and of `latestActivityAt`.
 *
 * @server
 */
export function recordActivity(input: NewActivity, pinned?: PinnedSubject): Activity {
  const kind = checkedKind(input.kind);
  const subjects = checkedSubjects(input.subjects);
  const loggedByUserId = checkedId(input.loggedByUserId, "The person who logged the activity");

  return db.tx(() => {
    const written = db.query<{ id: string }>`
      insert into crmActivities.activities (
        kind,
        occurredAt,
        loggedByUserId,
        doneByUserId,
        subject,
        body,
        durationMinutes,
        outcomeId
      ) values (
        ${kind},
        ${checkedOccurredAt(input.occurredAt)},
        ${loggedByUserId},
        ${checkedId(input.doneByUserId ?? loggedByUserId, "The person who did the activity")},
        ${required(input.subject, "A subject")},
        ${typed(input.body)}::text,
        ${checkedDuration(kind, input.durationMinutes)}::int,
        ${checkedOutcome(kind, input.outcomeId)}::uuid
      )
      returning id
    `.firstOrThrow();

    insertSubjects(written.id, subjects, pinned);

    return findActivity(written.id);
  });
}

/**
 * Changes an activity with no access check, for an app's own code. A
 * system entry is refused. A field left out keeps its value. A call or a meeting that becomes a note or an
 * email loses its duration and its outcome, and a call that becomes a
 * meeting loses its outcome, unless the changes give new ones. subjects
 * replaces the records the activity is about. Two changes to one activity
 * at the same moment are applied one after the other.
 *
 * @server
 */
export function changeActivity(id: string, changes: ActivityChanges, pinned?: PinnedSubject): Activity {
  return db.tx(() => {
    if (!isId(id)) {
      throw new NotFoundError("No activity has that id.");
    }

    // The row is locked first, so a second change waits and then reads what
    // this one wrote.
    db.query`
      select a.id
      from crmActivities.activities a
      where a.id = ${id}
      for update
    `.firstOrThrow("No activity has that id.");

    const stored = findActivity(id);

    refuseSystem(stored);

    const kind = changes.kind === undefined ? stored.kind : loggedKind(changes.kind);
    const kept = kind === stored.kind;
    const duration = changes.durationMinutes === undefined && hasOutcome(kind)
      ? stored.durationMinutes
      : changes.durationMinutes;
    const outcomeId = changes.outcomeId === undefined && kept ? stored.outcomeId : changes.outcomeId;

    db.query`
      update crmActivities.activities a
      set
        kind = ${kind},
        occurredAt = ${changes.occurredAt === undefined ? stored.occurredAt : checkedOccurredAt(changes.occurredAt)},
        doneByUserId = ${checkedId(changes.doneByUserId ?? stored.doneByUserId, "The person who did the activity")},
        subject = ${required(changes.subject ?? stored.subject, "A subject")},
        body = ${changes.body === undefined ? stored.body : typed(changes.body)}::text,
        durationMinutes = ${checkedDuration(kind, duration)}::int,
        outcomeId = ${checkedOutcome(kind, outcomeId)}::uuid
      where a.id = ${stored.id}
    `;

    if (changes.subjects !== undefined) {
      replaceSubjects(stored, checkedSubjects(changes.subjects), pinned);
    }

    return findActivity(stored.id);
  });
}

/* Makes the records of an activity the given ones: the rows of records no
   longer named go, and a row is written for each new one. A record that
   stays keeps its row. */
function replaceSubjects(stored: Activity, subjects: SubjectRef[], pinned?: PinnedSubject): void {
  const added = subjects.filter((subject) => {
    return !stored.subjects.some((each) => sameSubject(each, subject));
  });

  db.query`
    delete from crmActivities.activitySubjects s
    where
      s.activityId = ${stored.id}
      and not exists (
        select 1
        from unnest(
          ${subjects.map((subject) => subject.kind)}::text[],
          ${subjects.map((subject) => subject.id)}::uuid[]
        ) as kept (subjectKind, subjectId)
        where
          kept.subjectKind = s.subjectKind
          and kept.subjectId = s.subjectId
      )
  `;

  if (added.length > 0) {
    insertSubjects(stored.id, added, pinned);
  }
}

/**
 * Deletes an activity with no access check, for an app's own code. It
 * leaves every timeline it was on.
 *
 * @server
 */
export function removeActivity(id: string): void {
  const stored = findActivity(id);

  db.query`
    delete from crmActivities.activities a
    where a.id = ${stored.id}
  `;
}

/**
 * Takes a record off every activity, for an app that deletes the record,
 * and returns how many activities were deleted with it: the ones that were
 * about no other record.
 *
 * @server
 */
export function forgetSubject(subject: SubjectRef): number {
  const ref = checkedSubject(subject);

  return db.tx(() => {
    const alone = db.query<{ id: string }>`
      delete from crmActivities.activities a
      where
        exists (
          select 1
          from crmActivities.activitySubjects s
          where
            s.activityId = a.id
            and s.subjectKind = ${ref.kind}
            and s.subjectId = ${ref.id}
        )
        and not exists (
          select 1
          from crmActivities.activitySubjects other
          where
            other.activityId = a.id
            and (other.subjectKind, other.subjectId) <> (${ref.kind}, ${ref.id}::uuid)
        )
      returning a.id
    `.all();

    db.query`
      delete from crmActivities.activitySubjects s
      where
        s.subjectKind = ${ref.kind}
        and s.subjectId = ${ref.id}
    `;

    return alone.length;
  });
}

/**
 * Logs an activity as the current user, from the app's currentUserId hook.
 * It needs the Log action for each record the activity is about.
 *
 * @rpc
 */
export function logActivity(input: Omit<NewActivity, "loggedByUserId">): Activity {
  // Every id is read once, here, and a value that is not an id is refused
  // before the hook is asked. Every line below uses these values and never
  // the ones the browser sent.
  const subjects = checkedSubjects(input.subjects);
  const doneByUserId = sentDoer(input.doneByUserId);
  const outcomeId = sentOutcome(input.outcomeId);

  for (const subject of subjects) {
    authorize(CrmActivitiesAction.Log, { subject });
  }

  const me = currentUser();

  if (me === null) {
    throw new ValidationError("Nobody is signed in to log this activity.");
  }

  authorizeDoer(doneByUserId, me);

  return recordActivity({
    ...input,
    kind: loggedKind(input.kind),
    subjects,
    doneByUserId,
    outcomeId,
    loggedByUserId: me,
  });
}

/**
 * Decides who did an activity a browser sent. The signed-in person did it,
 * and so did the person the stored activity names already. Any other person
 * has to be one the app's users hook offers, and the caller needs the Change
 * action for that person's own entries: the hook is asked about an activity
 * that person both logged and did. A caller the hook lets change only their
 * own entries so logs only what they did themselves.
 *
 * @server
 */
export function authorizeDoer(doneByUserId: unknown, me: string | null, stored?: string): void {
  if (doneByUserId === undefined || doneByUserId === null || doneByUserId === stored) {
    return;
  }

  if (me === null) {
    throw new ForbiddenError();
  }

  if (doneByUserId === me) {
    return;
  }

  const doer = checkedId(doneByUserId, "The person who did the activity");

  if (!userOptions().some((user) => user.id === doer)) {
    throw new ForbiddenError();
  }

  authorize(CrmActivitiesAction.Change, { activity: { loggedByUserId: doer, doneByUserId: doer } });
}

/**
 * Asks the Log action for each record a change adds to an activity: a
 * record among `subjects` that the stored activity is not about yet. A
 * change that adds a record puts the activity on that record's timeline,
 * which is logging on it.
 *
 * @server
 */
export function authorizeAdded(stored: SubjectRef[], subjects: SubjectRef[] | undefined): void {
  if (subjects === undefined) {
    return;
  }

  for (const subject of checkedSubjects(subjects)) {
    if (!stored.some((each) => sameSubject(each, subject))) {
      authorize(CrmActivitiesAction.Log, { subject });
    }
  }
}

/**
 * The records among `subjects` that the person may not read: the hook
 * refuses the Read action for each. They are not the person's to change, so
 * a change a browser sends keeps them on the activity as they are stored,
 * and the records it names replace the others. `own` is the record of the
 * timeline the person is reading, which the hook was asked about already.
 *
 * @server
 */
export function unreadable(subjects: SubjectRef[], own?: SubjectRef): SubjectRef[] {
  return subjects.filter((each) => {
    return !(own && sameSubject(each, own)) && !allowed(CrmActivitiesAction.Read, { subject: each });
  });
}

/* The activity a browser named by id, for a change. The id is one `sentId`
   returned: a value that is not an id never reaches here. For an id no
   activity has, the hook is asked for the Change action with no activity. A
   person it refuses, such as one who changes only their own entries, gets
   the ForbiddenError another person's activity gives, so the answer does
   not say whether the id names an activity. Only a person it allows gets
   the NotFoundError. The caller then asks the hook about the activity
   returned. */
function activityNamed(id: string): Activity {
  const stored = db.query<Activity>`
    select ${activityColumns()}
    from crmActivities.activities a
    where a.id = ${id}
  `.first();

  if (!stored) {
    authorize(CrmActivitiesAction.Change);

    throw new NotFoundError("No activity has that id.");
  }

  return stored;
}

/**
 * Changes an activity. It needs the Change action, and the hook is given
 * who logged the activity and who did it. A record the change adds to the
 * activity also needs the Log action. The activity returned names the
 * records the caller has the Read action for.
 *
 * @rpc
 */
export function updateActivity(id: string, changes: ActivityChanges): Activity {
  requireUser();

  // Every id is read once, here, before the activity is looked for and the
  // hook is asked. Every line below uses these values and never the ones
  // the browser sent.
  const activityId = sentId(id, "No activity has that id.");

  const sent: ActivityChanges = {
    ...changes,
    subjects: changes.subjects === undefined ? undefined : checkedSubjects(changes.subjects),
    doneByUserId: sentDoer(changes.doneByUserId),
    outcomeId: sentOutcome(changes.outcomeId),
  };

  const stored = activityNamed(activityId);

  authorize(CrmActivitiesAction.Change, {
    activity: { loggedByUserId: stored.loggedByUserId, doneByUserId: stored.doneByUserId },
  });

  authorizeAdded(stored.subjects, sent.subjects);
  authorizeDoer(sent.doneByUserId, currentUser(), stored.doneByUserId);

  // The hook is asked which records the caller may read before the change
  // is written, so a hook that throws stops the change.
  const readable = (sent.subjects ?? stored.subjects).filter((subject) => {
    return allowed(CrmActivitiesAction.Read, { subject });
  });

  // The records the caller named replace the ones the caller may read. A
  // stored record the caller may not read stays on the activity.
  const subjects = sent.subjects === undefined
    ? undefined
    : [...sent.subjects, ...unreadable(stored.subjects)];

  const changed = changeActivity(stored.id, { ...sent, subjects });

  return {
    ...changed,
    subjects: changed.subjects.filter((subject) => readable.some((each) => sameSubject(each, subject))),
  };
}

/**
 * Deletes an activity. It needs the Change action, and the hook is given
 * who logged the activity and who did it.
 *
 * @rpc
 */
export function deleteActivity(id: string): void {
  requireUser();

  const stored = activityNamed(sentId(id, "No activity has that id."));

  authorize(CrmActivitiesAction.Change, {
    activity: { loggedByUserId: stored.loggedByUserId, doneByUserId: stored.doneByUserId },
  });

  refuseSystem(stored);
  removeActivity(stored.id);
}

/* The words of a search as a query of the search column: every word, or a
   word that starts with it. Null for a search with no letter or digit. */
function searchQuery(search: string | undefined): string | null {
  const words = (search ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");

  return words.length === 0 ? null : words.map((word) => `${word}:*`).join(" & ");
}

/* The where clause of an activity filter. */
function activityFilter(filter: ActivityFilter): Sql {
  const filters: Sql[] = [sql`true`];
  const words = searchQuery(filter.search);

  if (filter.kind !== undefined) {
    filters.push(sql`a.kind = ${checkedKind(filter.kind)}`);
  } else {
    filters.push(loggedByPeople());
  }

  if (filter.doneByUserId !== undefined) {
    filters.push(sql`a.doneByUserId = ${checkedId(filter.doneByUserId, "A person")}`);
  }

  if (filter.fromOn !== undefined) {
    filters.push(sql`a.occurredAt >= ${dayStart(checkedDay(filter.fromOn, "The first day"))}`);
  }

  if (filter.toOn !== undefined) {
    filters.push(sql`a.occurredAt < ${dayStart(addDays(checkedDay(filter.toOn, "The last day"), 1))}`);
  }

  if (words !== null) {
    filters.push(sql`a.search @@ to_tsquery('simple', ${words})`);
  }

  if (filter.subject !== undefined) {
    const subject = checkedSubject(filter.subject);

    filters.push(sql`
      exists (
        select 1
        from crmActivities.activitySubjects s
        where
          s.activityId = a.id
          and s.subjectKind = ${subject.kind}
          and s.subjectId = ${subject.id}
      )
    `);
  }

  return sql.join(filters, sql` and `);
}

/* An activity row without the names of its records. */
type UnnamedRow = Omit<ActivityRow, "labels">;

/* Gives each row the names of its records, with one call of the app's
   subjects hook for every record the rows mention. */
function named(rows: UnnamedRow[]): ActivityRow[] {
  const asked: SubjectRef[] = [];

  for (const row of rows) {
    for (const subject of row.subjects) {
      if (!asked.some((each) => sameSubject(each, subject))) {
        asked.push(subject);
      }
    }
  }

  const names = namesOf(asked);

  return rows.map((row) => {
    const labels = row.subjects.map((subject): SubjectLabel => {
      return { ...subject, name: names[subjectKey(subject)] ?? kindWord(subject.kind) };
    });

    return { ...row, labels };
  });
}

/**
 * The names the app's subjects hook gives the records, by `subjectKey`. A
 * record the hook leaves out has no entry.
 *
 * @server
 */
export function namesOf(subjects: SubjectRef[]): Record<string, string> {
  const names: Record<string, string> = {};

  for (const label of subjectLabels(subjects)) {
    names[subjectKey(label)] = label.name;
  }

  return names;
}

/**
 * One page of the activities that pass a filter, the latest first, each
 * with its outcome's name, the names of its records and its day and time on
 * the app server's clock, and how many activities pass the filter. page
 * counts from 1.
 *
 * @server
 */
export function listActivitiesPage(filter: ActivityFilter, page: number, pageSize: number): Paged<ActivityRow> {
  const where = activityFilter(filter);
  const zone = serverZone();

  const counted = db.query<{ total: number }>`
    select count(*)::int as total
    from crmActivities.activities a
    where ${where}
  `.firstOrThrow();

  const rows = db.query<UnnamedRow>`
    select
      ${activityColumns()},
      to_char(a.occurredAt at time zone ${zone}, 'YYYY-MM-DD') as occurredOn,
      to_char(a.occurredAt at time zone ${zone}, 'HH24:MI') as occurredTime,
      o.name as outcomeName
    from crmActivities.activities a
    left join crmActivities.outcomes o on o.id = a.outcomeId
    where ${where}
    order by
      a.occurredAt desc,
      a.id desc
    limit ${pageSize}::int
    offset ${(page - 1) * pageSize}::int
  `.all();

  return { rows: named(rows), total: counted.total };
}

/**
 * When the latest activity about each record happened, by the record's id,
 * for many records of one kind in one query. A record with no activity has
 * no entry. A system entry is no activity here: a deal the app moved is
 * not a deal somebody called. A deals board reads it to mark the deals nobody has touched.
 *
 * @server
 */
export function latestActivityAt(kind: string, ids: string[]): Record<string, Date> {
  const latest: Record<string, Date> = {};

  if (ids.length === 0) {
    return latest;
  }

  const first = checkedSubject({ kind, id: ids[0] });

  const rows = db.query<{ subjectId: string; latestAt: Date }>`
    select
      s.subjectId,
      max(a.occurredAt) as latestAt
    from crmActivities.activitySubjects s
    join crmActivities.activities a on a.id = s.activityId
    where
      s.subjectKind = ${first.kind}
      and s.subjectId = any(${ids.map((id) => checkedId(id, "A record"))}::uuid[])
      and ${loggedByPeople()}
    group by s.subjectId
  `.all();

  for (const row of rows) {
    latest[row.subjectId] = row.latestAt;
  }

  return latest;
}

/* The instants a period of days starts and ends at on the server's clock. */
function period(fromOn: string, toOn: string): { from: Date; to: Date } {
  return {
    from: dayStart(checkedDay(fromOn, "The first day")),
    to: dayStart(addDays(checkedDay(toOn, "The last day"), 1)),
  };
}

/**
 * How many activities of each kind happened from one day through another,
 * the most first. A kind with none is left out.
 *
 * @server
 */
export function countByKind(fromOn: string, toOn: string): KindCount[] {
  const range = period(fromOn, toOn);

  return db.query<KindCount>`
    select
      a.kind,
      count(*)::int as count
    from crmActivities.activities a
    where
      a.occurredAt >= ${range.from}
      and a.occurredAt < ${range.to}
      and ${loggedByPeople()}
    group by a.kind
    order by
      count(*) desc,
      arrayPosition(${Object.values(ActivityKind)}::text[], a.kind)
  `.all();
}

/**
 * How many activities each person did from one day through another, the
 * most first. A person with none is left out.
 *
 * @server
 */
export function countByUser(fromOn: string, toOn: string): UserCount[] {
  const range = period(fromOn, toOn);

  return db.query<UserCount>`
    select
      a.doneByUserId as userId,
      count(*)::int as count
    from crmActivities.activities a
    where
      a.occurredAt >= ${range.from}
      and a.occurredAt < ${range.to}
      and ${loggedByPeople()}
    group by a.doneByUserId
    order by
      count(*) desc,
      a.doneByUserId
  `.all();
}

/**
 * How many activities happened on each day from one day through another,
 * by the day of the app server's clock. Every day of the period has a row,
 * and a day with none has a count of 0.
 *
 * @server
 */
export function countByDay(fromOn: string, toOn: string): DayCount[] {
  const range = period(fromOn, toOn);
  const zone = serverZone();

  return db.query<DayCount>`
    select
      to_char(days.day, 'YYYY-MM-DD') as day,
      count(a.id)::int as count
    from generate_series(${fromOn}::date, ${toOn}::date, interval '1 day') as days (day)
    left join crmActivities.activities a
      on a.occurredAt >= ${range.from}
      and a.occurredAt < ${range.to}
      and ${loggedByPeople()}
      and (a.occurredAt at time zone ${zone})::date = days.day::date
    group by days.day
    order by days.day
  `.all();
}
