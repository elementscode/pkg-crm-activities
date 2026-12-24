import { ForbiddenError, NotFoundError, ValidationError, test, assert, equal, throws, db, uuidv7 } from "@elements/app";
import { deleteActivity, logActivity, updateActivity } from "./activities";
import { ActivityKind, SubjectRef, TimelineEntry, localStamp, stampDay, stampTime } from "./models";
import { moveOutcome, recordOutcome, removeOutcome, restoreOutcome, saveOutcome } from "./outcomes";
import { loadTimeline, timelineDetails, timelineEntries } from "./timeline";
import { ADA, BEN, note, setUp } from "./test-data";

/* The two records of this file. Their ids are in no other test file, and
   each has letters, so the id in capitals is another text. */
const COMPANY: SubjectRef = { kind: "company", id: "abcdef01-cccc-4ccc-8ccc-cccccccccccc" };

const DEAL: SubjectRef = { kind: "deal", id: "abcdef02-dddd-4ddd-8ddd-dddddddddddd" };

/* The handlers of the live timeline, as the runtime calls them with the
   row a browser sent. */
const live = timelineEntries.config;

/* A value that is not the text of an id and that code which converts it to
   text reads as the id: each with its name. */
function shapesOf(id: string): Record<string, unknown> {
  return {
    "an array that holds the id": [id],
    "an object whose toString returns the id": { toString: () => id },
    "a number": 12345,
    "the id with spaces around it": ` ${id} `,
    "the id in capitals": id.toUpperCase(),
  };
}

/* Whether an id has a letter, so that the id in capitals is another text. */
function lettered(id: string): boolean {
  return /[a-f]/.test(id);
}

/* A note Ben logged about the company with its row of the company's
   timeline, and an outcome of a call. Ada is signed in, so each is a row of
   another person. The database makes their ids, and one with no letter is
   made again. */
function ground() {
  setUp();

  let activity = note(COMPANY, { subject: "Ids held", loggedByUserId: BEN.id });
  let row = loadTimeline(COMPANY).entries.toArray().find((each) => each.activityId === activity.id)!;

  while (!lettered(activity.id) || !lettered(row.id)) {
    activity = note(COMPANY, { subject: "Ids held", loggedByUserId: BEN.id });
    row = loadTimeline(COMPANY).entries.toArray().find((each) => each.activityId === activity.id)!;
  }

  let outcome = recordOutcome({ kind: ActivityKind.Call, name: `Ids outcome ${uuidv7()}` });

  while (!lettered(outcome.id)) {
    outcome = recordOutcome({ kind: ActivityKind.Call, name: `Ids outcome ${uuidv7()}` });
  }

  return { activity, row, outcome };
}

type Ground = ReturnType<typeof ground>;

/* How many rows each table holds and when a row was last changed, so a
   refused write that still wrote is seen. */
function counts(): unknown {
  return db.query`
    select
      (select count(*) from crmActivities.activities)::int as activities,
      (select count(*) from crmActivities.activitySubjects)::int as subjects,
      (select count(*) from crmActivities.outcomes)::int as outcomes,
      (select max(updatedAt) from crmActivities.activities) as activityChangedAt,
      (select max(updatedAt) from crmActivities.activitySubjects) as subjectChangedAt,
      (select max(updatedAt) from crmActivities.outcomes) as outcomeChangedAt
  `.firstOrThrow();
}

/* A row as a timeline's log form sends it: a call on the company. */
function typedRow(): Partial<TimelineEntry> {
  const now = localStamp(new Date());

  return {
    id: uuidv7(),
    subjectKind: COMPANY.kind,
    subjectId: COMPANY.id,
    kind: ActivityKind.Call,
    occurredOn: stampDay(now),
    occurredTime: stampTime(now),
    subject: "Ids typed",
    subjects: [],
  };
}

/*
 * Every argument of an @rpc function, of `loadTimeline` and of a handler of
 * the live timeline that names a row, with the real id it is tested with
 * and a call that sends a value in its place. The ids of the other
 * arguments are real, so only the one value is wrong.
 */
function entryPoints(made: Ground): Record<string, { id: string; call: (sent: any) => unknown }> {
  const { activity, row, outcome } = made;
  const typed = { kind: ActivityKind.Call, subject: "Ids logged" };

  return {
    "loadTimeline subject.id": { id: COMPANY.id, call: (sent) => loadTimeline({ kind: "company", id: sent }) },
    "timelineDetails subject.id": {
      id: COMPANY.id,
      call: (sent) => timelineDetails({ kind: "company", id: sent }, [row.id]),
    },
    "timelineDetails rowIds": { id: row.id, call: (sent) => timelineDetails(COMPANY, [sent]) },
    "logActivity subjects, the first id": {
      id: COMPANY.id,
      call: (sent) => logActivity({ ...typed,subjects: [{ kind: "company", id: sent }] }),
    },
    "logActivity subjects, a later id": {
      id: DEAL.id,
      call: (sent) => logActivity({ ...typed,subjects: [COMPANY, { kind: "deal", id: sent }] }),
    },
    "logActivity doneByUserId": {
      id: BEN.id,
      call: (sent) => logActivity({ ...typed,subjects: [COMPANY], doneByUserId: sent }),
    },
    "logActivity outcomeId": {
      id: outcome.id,
      call: (sent) => logActivity({ ...typed,subjects: [COMPANY], outcomeId: sent }),
    },
    "updateActivity id": { id: activity.id, call: (sent) => updateActivity(sent, { subject: "Ids taken" }) },
    "updateActivity subjects": {
      id: DEAL.id,
      call: (sent) => updateActivity(activity.id, { subjects: [COMPANY, { kind: "deal", id: sent }] }),
    },
    "updateActivity doneByUserId": {
      id: ADA.id,
      call: (sent) => updateActivity(activity.id, { doneByUserId: sent }),
    },
    "updateActivity outcomeId": {
      id: outcome.id,
      call: (sent) => updateActivity(activity.id, { kind: ActivityKind.Call, outcomeId: sent }),
    },
    "deleteActivity id": { id: activity.id, call: (sent) => deleteActivity(sent) },
    "a timeline's insert subjectId": {
      id: COMPANY.id,
      call: (sent) => live.insert!({ ...typedRow(), subjectId: sent }),
    },
    "a timeline's insert id": { id: row.id, call: (sent) => live.insert!({ ...typedRow(), id: sent }) },
    "a timeline's insert subjects": {
      id: DEAL.id,
      call: (sent) => live.insert!({ ...typedRow(), subjects: [{ kind: "deal", id: sent }] }),
    },
    "a timeline's insert doneByUserId": {
      id: BEN.id,
      call: (sent) => live.insert!({ ...typedRow(), doneByUserId: sent }),
    },
    "a timeline's insert outcomeId": {
      id: outcome.id,
      call: (sent) => live.insert!({ ...typedRow(), outcomeId: sent }),
    },
    "a timeline's update subjectId": {
      id: COMPANY.id,
      call: (sent) => live.update!({ ...row, subjectId: sent, subject: "Ids taken" }),
    },
    "a timeline's update id": { id: row.id, call: (sent) => live.update!({ ...row, id: sent, subject: "Ids taken" }) },
    "a timeline's update subjects": {
      id: DEAL.id,
      call: (sent) => live.update!({ ...row, subjects: [COMPANY, { kind: "deal", id: sent }] }),
    },
    "a timeline's update doneByUserId": {
      id: ADA.id,
      call: (sent) => live.update!({ ...row, doneByUserId: sent }),
    },
    "a timeline's update outcomeId": {
      id: outcome.id,
      call: (sent) => live.update!({ ...row, kind: ActivityKind.Call, outcomeId: sent }),
    },
    "a timeline's delete subjectId": { id: COMPANY.id, call: (sent) => live.delete!({ ...row, subjectId: sent }) },
    "a timeline's delete id": { id: row.id, call: (sent) => live.delete!({ ...row, id: sent }) },
    "saveOutcome id": {
      id: outcome.id,
      call: (sent) => saveOutcome({ id: sent, kind: ActivityKind.Call, name: `Ids renamed ${uuidv7()}` }),
    },
    "moveOutcome id": { id: outcome.id, call: (sent) => moveOutcome(sent, -1) },
    "removeOutcome id": { id: outcome.id, call: (sent) => removeOutcome(sent) },
    "restoreOutcome id": { id: outcome.id, call: (sent) => restoreOutcome(sent) },
  };
}

test("ids", () => {
  test("a value that is not the text of an id is refused by every @rpc function, loadTimeline and every handler of the live timeline before the hook is asked, and nothing is written", () => {
    const made = ground();
    let asked = 0;

    setUp({
      authorize: () => {
        asked++;

        return true;
      },
    });

    const before = counts();

    for (const [name, entry] of Object.entries(entryPoints(made))) {
      assert(lettered(entry.id), `${name} is tested with an id that has a letter`);

      for (const [shape, sent] of Object.entries(shapesOf(entry.id))) {
        const err = throws(() => entry.call(sent));

        assert(
          err instanceof NotFoundError || err instanceof ValidationError,
          `${name} sent ${shape} threw ${err}`,
        );

        equal([name, shape, asked], [name, shape, 0]);
        equal([name, shape, counts()], [name, shape, before]);
      }
    }
  });

  test("the real id is taken by every one of them: the hook is asked, and refuses", () => {
    const made = ground();
    let asked = 0;

    setUp({
      authorize: () => {
        asked++;

        return false;
      },
    });

    const before = counts();

    for (const [name, entry] of Object.entries(entryPoints(made))) {
      const was = asked;
      const err = throws(() => entry.call(entry.id));

      assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      equal([name, asked], [name, was + 1]);
    }

    equal(counts(), before);
  });
});
