import { LiveTable, Sql, ValidationError, db, sql } from "@elements/app";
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
import { checkedId, checkedSubject, checkedDay, required } from "./checks";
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
} from "./models";
import { offeredOutcomes } from "./outcomes";

/* A time within this long of the server's clock is taken as now, so an
   entry logged "now" has the instant it was written and not the start of
   its minute. */
const NOW_WINDOW = 90 * 1000;

/* The rows of a timeline that pass a where clause: one for each record an
   activity is about, with the activity, the name of its outcome, and its
   day and time on the app server's clock. */
function entrySelect(where: Sql): Sql {
  const zone = serverZone();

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
        where about.activityId = a.id
      ) as subjects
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

/* One stored row of a record's timeline, or a NotFoundError. */
function readEntry(rowId: unknown, subject: SubjectRef): TimelineEntry {
  const id = checkedId(rowId, "An entry of a timeline");

  return db.query<TimelineEntry>(entrySelect(sql`s.id = ${id} and ${ofSubject(subject)}`))
    .firstOrThrow("This timeline has no such activity.");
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
  const subject = subjectOf(item);

  authorize(CrmActivitiesAction.Log, { subject });

  // Every other record the row names gets the activity on its timeline
  // too, so each one is asked for like the timeline's own.
  const subjects = subjectsOf(item, subject);

  authorizeAdded([subject], subjects);

  const me = currentUser();

  if (me === null) {
    throw new ValidationError("Nobody is signed in to log this activity.");
  }

  authorizeDoer(item.doneByUserId, me);

  const pinned: PinnedSubject = { subject, rowId: checkedId(item.id, "An entry of a timeline") };

  return db.tx(() => {
    const activity = recordActivity(
      {
        kind: loggedKind(item.kind),
        occurredAt: instantOf(item.occurredOn, item.occurredTime),
        loggedByUserId: me,
        doneByUserId: item.doneByUserId ?? me,
        subject: item.subject ?? "",
        body: item.body,
        durationMinutes: item.durationMinutes,
        outcomeId: item.outcomeId,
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

    return readEntry(pinned.rowId, subject);
  });
}

/* Saves the changes a timeline's edit form sent. The time changes only
   when the form shows another minute than the stored one. */
function changeEntry(item: TimelineEntry): TimelineEntry {
  requireUser();

  const subject = subjectOf(item);
  const stored = readEntry(item.id, subject);

  authorize(CrmActivitiesAction.Change, { activity: peopleOf(stored) });
  authorizeAdded(stored.subjects, subjectsOf(item, subject));
  authorizeDoer(item.doneByUserId, currentUser(), stored.doneByUserId);

  const changes: ActivityChanges = {
    kind: item.kind,
    doneByUserId: item.doneByUserId,
    subject: item.subject,
    body: item.body,
    durationMinutes: item.durationMinutes,
    outcomeId: item.outcomeId,
    subjects: subjectsOf(item, subject),
  };

  if (item.occurredOn !== stored.occurredOn || item.occurredTime !== stored.occurredTime) {
    changes.occurredAt = instantOf(item.occurredOn, item.occurredTime) ?? new Date();
  }

  return db.tx(() => {
    changeActivity(stored.activityId, changes, { subject, rowId: stored.id });

    return readEntry(stored.id, subject);
  });
}

/* Deletes the activity of a row, from every timeline it is on. */
function deleteEntry(item: TimelineEntry): void {
  requireUser();

  const stored = readEntry(item.id, subjectOf(item));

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

/* What the hooks say about rows of a timeline: the name of every record
   the rows mention, and for each pair of people whether the current person
   may change their activity. The hooks are asked once for each distinct
   record and pair, however many rows there are. */
function detailsOf(rows: TimelineEntry[], own: SubjectRef): TimelineDetails {
  const seen: SubjectRef[] = [];
  const refs: SubjectRef[] = [];
  const changeable: Record<string, boolean> = {};

  for (const row of rows) {
    for (const subject of row.subjects) {
      if (seen.some((each) => sameSubject(each, subject))) {
        continue;
      }

      seen.push(subject);

      // The caller was authorized to read the timeline's own record. Each
      // other record an entry is about is asked for once, and one the
      // person may not read gets no name: the page shows its kind.
      if (sameSubject(subject, own) || allowed(CrmActivitiesAction.Read, { subject })) {
        refs.push(subject);
      }
    }

    const people = peopleOf(row);

    // Nobody changes a system entry, so the hook is not asked about one.
    if (!isSystem(row) && changeable[peopleKey(people)] === undefined) {
      changeable[peopleKey(people)] = allowed(CrmActivitiesAction.Change, { activity: people });
    }
  }

  return { names: namesOf(refs), changeable };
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
  authorize(CrmActivitiesAction.Read, { subject });

  const ref = checkedSubject(subject);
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
  authorize(CrmActivitiesAction.Read, { subject });

  const ref = checkedSubject(subject);
  const ids = rowIds.map((id) => checkedId(id, "An entry of a timeline"));

  if (ids.length === 0) {
    return { names: {}, changeable: {} };
  }

  const rows = db.query<TimelineEntry>(
    entrySelect(sql`s.id = any(${ids}::uuid[]) and ${ofSubject(ref)}`),
  ).all();

  return detailsOf(rows, ref);
}
