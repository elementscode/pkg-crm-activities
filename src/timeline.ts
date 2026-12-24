import { LiveTable, NotFoundError, Sql, ValidationError, db, sql } from "@elements/app";
import {
  PinnedSubject,
  authorizeAdded,
  authorizeDoer,
  changeActivity,
  loggedKind,
  namesOf,
  recordActivity,
  refuseSystem,
  removeActivity,
  serverZone,
} from "./activities";
import { checkedId, checkedSubject, checkedSubjects, checkedDay, required, sentDoer, sentOutcome } from "./checks";
import {
  TIMELINE_PAGE_SIZE,
  allowed,
  authorize,
  canFollowUp,
  createFollowUp,
  currentUser,
  requireUser,
  userOptions,
} from "./configure";
import {
  AboutRef,
  ActivityChanges,
  ActivityPeople,
  CrmActivitiesAction,
  SubjectRef,
  TimelineData,
  TimelineDetails,
  TimelineEntry,
  UserOption,
  isStamp,
  isSystem,
  localStamp,
  peopleKey,
  sameSubject,
  subjectKey,
} from "./models";
import { offeredOutcomes } from "./outcomes";

/* A time within this long of the server's clock is taken as now, so an
   entry logged "now" has the instant it was written and not the start of
   its minute. */
const NOW_WINDOW = 90 * 1000;

/* The rows of a timeline that pass a where clause: one for each record an
   activity is about, with the activity, the name of its outcome, and its
   day and time on the app server's clock.

   A live view sends every reader of a timeline the same row, whoever they
   are, so the row a browser receives names the timeline's own record and no
   other: `subjects` is that one record, and `otherSubjects` says how many
   more there are. With `stored` the row names every record, for the server's
   own checks, and it is never sent. */
function entrySelect(where: Sql, stored: boolean = false): Sql {
  const zone = serverZone();
  const named = stored ? sql`true` : sql`about.id = s.id`;

  return sql`
    select
      s.id,
      s.subjectKind,
      s.subjectId,
      a.id as activityId,
      a.kind,
      a.occurredAt,
      to_char(a.occurredAt at time zone ${zone}, 'YYYY-MM-DD') as occurredOn,
      to_char(a.occurredAt at time zone ${zone}, 'HH24:MI') as occurredTime,
      a.loggedByUserId,
      a.doneByUserId,
      a.subject,
      a.body,
      a.durationMinutes,
      a.outcomeId,
      o.name as outcomeName,
      (
        select json_agg(
          json_build_object('kind', about.subjectKind, 'id', about.subjectId)
          order by about.subjectKind, about.subjectId
        )
        from crmActivities.activitySubjects about
        where
          about.activityId = a.id
          and ${named}
      ) as subjects,
      (
        select count(*) - 1
        from crmActivities.activitySubjects about
        where about.activityId = a.id
      )::int as otherSubjects
    from crmActivities.activitySubjects s
    join crmActivities.activities a on a.id = s.activityId
    left join crmActivities.outcomes o on o.id = a.outcomeId
    where ${where}
  `;
}

/* The where clause of one record's timeline. */
function ofSubject(subject: SubjectRef): Sql {
  return sql`s.subjectKind = ${subject.kind} and s.subjectId = ${subject.id}`;
}

/* The record a row of a timeline belongs to. */
function subjectOf(item: Partial<TimelineEntry>): SubjectRef {
  return checkedSubject({ kind: item.subjectKind ?? "", id: item.subjectId ?? "" });
}

/* One stored row of a record's timeline with every record its entry is
   about, for a change. It is for the server's checks and is not sent. For
   an id the timeline has no row for, the hook is asked for the Change
   action about the record with no activity. A person it refuses, such as
   one who changes only their own entries, gets the ForbiddenError another
   person's entry gives, so the answer does not say whether the id names an
   entry. Only a person it allows gets the NotFoundError. The id is one
   `checkedId` returned. */
function readEntry(rowId: string, subject: SubjectRef): TimelineEntry {
  const entry = db.query<TimelineEntry>(entrySelect(sql`s.id = ${rowId} and ${ofSubject(subject)}`, true)).first();

  if (!entry) {
    authorize(CrmActivitiesAction.Change, { subject });

    throw new NotFoundError("This timeline has no such activity.");
  }

  return entry;
}

/* One row of a record's timeline as a browser receives it. A handler of
   the live view answers with it. */
function sentEntry(rowId: string, subject: SubjectRef): TimelineEntry {
  return db.query<TimelineEntry>(entrySelect(sql`s.id = ${rowId} and ${ofSubject(subject)}`))
    .firstOrThrow("This timeline has no such activity.");
}

/* The other records of each row of a timeline, by the row's id. */
function othersOf(rowIds: string[], own: SubjectRef): Map<string, SubjectRef[]> {
  const found = new Map<string, SubjectRef[]>();

  if (rowIds.length === 0) {
    return found;
  }

  const rows = db.query<{ rowId: string; kind: string; id: string }>`
    select
      s.id as rowId,
      about.subjectKind as kind,
      about.subjectId as id
    from crmActivities.activitySubjects s
    join crmActivities.activitySubjects about on about.activityId = s.activityId
    where
      s.id = any(${rowIds}::uuid[])
      and ${ofSubject(own)}
      and about.id <> s.id
    order by
      about.subjectKind,
      about.subjectId
  `.all();

  for (const row of rows) {
    found.set(row.rowId, [...(found.get(row.rowId) ?? []), { kind: row.kind, id: row.id }]);
  }

  return found;
}

function peopleOf(entry: TimelineEntry): ActivityPeople {
  return { loggedByUserId: entry.loggedByUserId, doneByUserId: entry.doneByUserId };
}

/* The instant of a day and a time on the server's clock. Undefined for a
   time that is now, give or take the window. */
function instantOf(occurredOn: unknown, occurredTime: unknown): Date | undefined {
  const stamp = `${occurredOn}T${occurredTime}`;

  if (!isStamp(stamp)) {
    throw new ValidationError("When the activity happened must be a day and a time.");
  }

  const at = new Date(`${stamp}:00`);

  return Math.abs(at.getTime() - Date.now()) <= NOW_WINDOW ? undefined : at;
}

/* The records a row sent by a browser names, with the timeline's own
   record always among them. */
function subjectsOf(item: Partial<TimelineEntry>, subject: SubjectRef): SubjectRef[] {
  const others = (item.subjects ?? []).filter((each) => !sameSubject(each, subject));

  return [subject, ...others];
}

/* Logs the activity a timeline's log form sent, as the current user, and
   gives its next step, when it has one, to the app. */
function logEntry(item: Partial<TimelineEntry>): TimelineEntry {
  // Every id of the row is read once, here, and a value that is not an id
  // is refused before the hook is asked. Every line below uses these values
  // and never the ones the browser sent.
  const subject = subjectOf(item);
  const subjects = checkedSubjects(subjectsOf(item, subject));
  const pinned: PinnedSubject = { subject, rowId: checkedId(item.id, "An entry of a timeline") };
  const doneByUserId = sentDoer(item.doneByUserId);
  const outcomeId = sentOutcome(item.outcomeId);

  authorize(CrmActivitiesAction.Log, { subject });

  // Every other record the row names gets the activity on its timeline
  // too, so each one is asked for like the timeline's own.
  authorizeAdded([subject], subjects);

  const me = currentUser();

  if (me === null) {
    throw new ValidationError("Nobody is signed in to log this activity.");
  }

  authorizeDoer(doneByUserId, me);

  return db.tx(() => {
    const activity = recordActivity(
      {
        kind: loggedKind(item.kind),
        occurredAt: instantOf(item.occurredOn, item.occurredTime),
        loggedByUserId: me,
        doneByUserId: doneByUserId ?? me,
        subject: item.subject ?? "",
        body: item.body,
        durationMinutes: item.durationMinutes,
        outcomeId,
        subjects,
      },
      pinned,
    );

    if (item.followUp) {
      if (!canFollowUp()) {
        throw new ValidationError("This app takes no next steps.");
      }

      createFollowUp({
        title: required(item.followUp.title, "The next step"),
        dueOn: checkedDay(item.followUp.dueOn, "The day the next step is due"),
        activity,
        userId: activity.doneByUserId,
      });
    }

    return sentEntry(pinned.rowId, subject);
  });
}

/* The records an entry is about that the person may not read. A change
   keeps them: the person's form never had them, so it cannot send them. */
function unreadable(stored: TimelineEntry, own: SubjectRef): SubjectRef[] {
  return stored.subjects.filter((each) => {
    return !sameSubject(each, own) && !allowed(CrmActivitiesAction.Read, { subject: each });
  });
}

/* Saves the changes a timeline's edit form sent. The time changes only
   when the form shows another minute than the stored one. */
function changeEntry(item: TimelineEntry): TimelineEntry {
  requireUser();

  // Every id of the row is read once, here, before the entry is looked for
  // and the hook is asked. Every line below uses these values and never the
  // ones the browser sent.
  const subject = subjectOf(item);
  const rowId = checkedId(item.id, "An entry of a timeline");
  const named = checkedSubjects(subjectsOf(item, subject));
  const doneByUserId = sentDoer(item.doneByUserId);
  const outcomeId = sentOutcome(item.outcomeId);
  const stored = readEntry(rowId, subject);

  authorize(CrmActivitiesAction.Change, { activity: peopleOf(stored) });

  const subjects = [...named, ...unreadable(stored, subject)];

  authorizeAdded(stored.subjects, subjects);
  authorizeDoer(doneByUserId, currentUser(), stored.doneByUserId);

  const changes: ActivityChanges = {
    kind: item.kind,
    doneByUserId,
    subject: item.subject,
    body: item.body,
    durationMinutes: item.durationMinutes,
    outcomeId,
    subjects,
  };

  if (item.occurredOn !== stored.occurredOn || item.occurredTime !== stored.occurredTime) {
    changes.occurredAt = instantOf(item.occurredOn, item.occurredTime) ?? new Date();
  }

  return db.tx(() => {
    changeActivity(stored.activityId, changes, { subject, rowId: stored.id });

    return sentEntry(stored.id, subject);
  });
}

/* Deletes the activity of a row, from every timeline it is on. */
function deleteEntry(item: TimelineEntry): void {
  requireUser();

  // The record and the row's id are read once, here, before the entry is
  // looked for and the hook is asked.
  const subject = subjectOf(item);
  const stored = readEntry(checkedId(item.id, "An entry of a timeline"), subject);

  authorize(CrmActivitiesAction.Change, { activity: peopleOf(stored) });

  refuseSystem(stored);
  removeActivity(stored.activityId);
}

/**
 * The live rows of every timeline. A view of it is one record's
 * activities, and `loadTimeline` opens one. A write through a view is
 * checked by the app's authorize hook like every other write of the
 * package, and a write from anywhere else reaches the open views through
 * the triggers of the migration.
 */
export const timelineEntries: LiveTable<TimelineEntry> = new LiveTable<TimelineEntry>({
  table: "crmActivities.activitySubjects",
  channel: "crmActivities.activitySubjects",
  fields: ["subjectKind", "subjectId"],
  select: (partition) => entrySelect(ofSubject(subjectOf(partition as Partial<TimelineEntry>))),
  insert: (item) => logEntry(item),
  update: (item) => changeEntry(item),
  delete: (item) => deleteEntry(item),
});

/* What the hooks say about rows of a timeline, for the person reading: the
   other records each entry is about with the names of the ones the person
   may read, and for each pair of people whether the person may change
   their activity. The hooks are asked once for each distinct record and
   pair, however many rows there are. A record the person may not read is
   given as its kind alone: no id and no name leave the server. */
function detailsOf(rows: TimelineEntry[], own: SubjectRef): TimelineDetails {
  const refs: SubjectRef[] = rows.length > 0 ? [own] : [];
  const readable = new Map<string, boolean>();
  const about: Record<string, AboutRef[]> = {};
  const changeable: Record<string, boolean> = {};
  const others = othersOf(rows.map((row) => row.id), own);

  for (const row of rows) {
    about[row.id] = (others.get(row.id) ?? []).map((subject): AboutRef => {
      const key = subjectKey(subject);

      // The caller was authorized to read the timeline's own record. Each
      // other record is asked for once.
      if (!readable.has(key)) {
        readable.set(key, allowed(CrmActivitiesAction.Read, { subject }));

        if (readable.get(key) === true) {
          refs.push(subject);
        }
      }

      return readable.get(key) === true ? subject : { kind: subject.kind, id: null };
    });

    const people = peopleOf(row);

    // Nobody changes a system entry, so the hook is not asked about one.
    if (!isSystem(row) && changeable[peopleKey(people)] === undefined) {
      changeable[peopleKey(people)] = allowed(CrmActivitiesAction.Change, { activity: people });
    }
  }

  return { names: namesOf(refs), changeable, about };
}

/* The people the "Done by" choice offers. The hook is asked once, about
   one other person, whether the current person may log what somebody else
   did: with yes the choice is everyone, and with no it is the current
   person alone. authorizeDoer decides each write. */
function doersOf(users: UserOption[], me: string | null): UserOption[] {
  const other = users.find((user) => user.id !== me);

  if (other === undefined) {
    return users;
  }

  const forOthers = allowed(CrmActivitiesAction.Change, {
    activity: { loggedByUserId: other.id, doneByUserId: other.id },
  });

  return forOthers ? users : users.filter((user) => user.id === me);
}

/**
 * What `<ActivityTimeline>` draws for one record: a live view of the
 * latest activities about it, the names the app's hooks give, and what the
 * current person may do. An app's page calls it in its route and passes
 * the result to the template. It needs the Read action for the record.
 *
 * @server
 */
export function loadTimeline(subject: SubjectRef): TimelineData {
  // The record is read once, here, and a value that is not a record is
  // refused before the hook is asked. The hook is asked about the record
  // the timeline is then read for.
  const ref = checkedSubject(subject);

  authorize(CrmActivitiesAction.Read, { subject: ref });

  const me = currentUser();

  const entries = timelineEntries.view(
    { subjectKind: ref.kind, subjectId: ref.id },
    { orderBy: "occurredAt desc", limit: TIMELINE_PAGE_SIZE },
  );

  const users = userOptions();

  return {
    subject: ref,
    entries,
    details: detailsOf(entries.toArray(), ref),
    users,
    doers: doersOf(users, me),
    outcomes: offeredOutcomes(),
    currentUserId: me,
    canLog: me !== null && allowed(CrmActivitiesAction.Log, { subject: ref }),
    canFollowUp: canFollowUp(),
    now: localStamp(new Date()),
  };
}

/**
 * What the hooks say about rows a timeline received after it was loaded:
 * rows of "Show earlier", and rows other people wrote. rowIds are ids of
 * rows of the record's timeline, and any other id is left out. It needs
 * the Read action for the record.
 *
 * @rpc
 */
export function timelineDetails(subject: SubjectRef, rowIds: string[]): TimelineDetails {
  // The record and the ids are read once, here, and a value that is not an
  // id is refused before the hook is asked.
  const ref = checkedSubject(subject);
  const ids = rowIds.map((id) => checkedId(id, "An entry of a timeline"));

  authorize(CrmActivitiesAction.Read, { subject: ref });

  if (ids.length === 0) {
    return { names: {}, changeable: {}, about: {} };
  }

  const rows = db.query<TimelineEntry>(
    entrySelect(sql`s.id = any(${ids}::uuid[]) and ${ofSubject(ref)}`),
  ).all();

  return detailsOf(rows, ref);
}
