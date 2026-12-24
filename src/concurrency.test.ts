/**
 * These tests commit for real, because two people who act at the same
 * moment are separate requests on separate database connections. Inside a
 * test's own transaction there is one connection and nothing runs in
 * parallel. Each test removes what it wrote.
 *
 * @test tx=false
 */
import { test, assert, equal, db, uuidv7 } from "@elements/app";
import { changeActivity, findActivity, recordActivity, removeActivity } from "./activities";
import { ActivityKind, SubjectRef } from "./models";
import { listOutcomes, moveOutcome, recordOutcome, removeOutcome } from "./outcomes";
import { ADA, BEN, setUp } from "./test-data";

/* Runs one call and returns the error it threw, or null, so one racer's
   error does not stop the others. */
async function attempt(call: () => unknown): Promise<Error | null> {
  try {
    await call();
  } catch (err) {
    return err as Error;
  }

  return null;
}

/* Runs the calls at the same time, each on its own connection. */
async function race(calls: (() => unknown)[]): Promise<(Error | null)[]> {
  return await Promise.all(calls.map((call) => attempt(call)));
}

function company(): SubjectRef {
  return { kind: "racetest", id: uuidv7() };
}

function cleanUp(tag: string): void {
  db.query`
    delete from crmActivities.activities a
    where exists (
      select 1
      from crmActivities.activitySubjects s
      where
        s.activityId = a.id
        and s.subjectKind = 'racetest'
    )
  `;

  // Every outcome these tests ever made, so a run that stopped part way
  // leaves nothing for the next one.
  db.query`
    delete from crmActivities.outcomes
    where
      name like 'Race %'
      or name like ${`${tag}%`}
  `;
}

test("activities under concurrency", () => {
  test("two reps who change one activity at the same moment both succeed, and each one's fields are kept", async () => {
    setUp();

    const tag = `Race ${uuidv7()}`;
    const written = recordActivity({
      kind: ActivityKind.Call,
      loggedByUserId: ADA.id,
      subject: "Before",
      subjects: [company()],
    });

    for (let round = 0; round < 10; round += 1) {
      const errors = await race([
        () => changeActivity(written.id, { subject: `Ada ${round}` }),
        () => changeActivity(written.id, { body: `Ben ${round}`, doneByUserId: BEN.id }),
        () => changeActivity(written.id, { durationMinutes: round + 1 }),
      ]);

      equal(errors.filter((err) => err !== null).map(String), []);

      const read = findActivity(written.id);

      // The second writer waited for the first and read its row, so no field went back.
      equal(read.subject, `Ada ${round}`);
      equal(read.body, `Ben ${round}`);
      equal(read.durationMinutes, round + 1);
      equal(read.doneByUserId, BEN.id);
    }

    cleanUp(tag);
  });

  test("a change that races a delete either lands before it or finds no activity, and leaves no row behind", async () => {
    setUp();

    const tag = `Race ${uuidv7()}`;

    for (let round = 0; round < 10; round += 1) {
      const about = company();
      const written = recordActivity({
        kind: ActivityKind.Note,
        loggedByUserId: ADA.id,
        subject: "Going",
        subjects: [about],
      });

      const [changed, removed] = await race([
        () => changeActivity(written.id, { subject: "Changed", subjects: [about, company()] }),
        () => removeActivity(written.id),
      ]);

      equal(removed, null);
      assert(changed === null || changed.name === "NotFoundError", `the change threw ${changed}`);
      equal(db.query`select 1 from crmActivities.activities where id = ${written.id}`.length, 0);
      equal(db.query`select 1 from crmActivities.activitySubjects where activityId = ${written.id}`.length, 0);
    }

    cleanUp(tag);
  });

  test("eight admins who add outcomes at the same moment each get a place of their own", async () => {
    setUp();

    const tag = `Race ${uuidv7()}`;
    const before = listOutcomes().filter((each) => each.kind === ActivityKind.Meeting).length;

    const errors = await race(Array.from({ length: 8 }, (unused, at) => {
      return () => recordOutcome({ kind: ActivityKind.Meeting, name: `${tag} ${at}` });
    }));

    equal(errors.filter((err) => err !== null).map(String), []);

    const positions = listOutcomes()
      .filter((each) => each.kind === ActivityKind.Meeting)
      .map((each) => each.position)
      .sort((a, b) => a - b);

    equal(positions.length, before + 8);
    equal(new Set(positions).size, positions.length);

    cleanUp(tag);
  });

  test("two admins who add the same name at the same moment: one adds it and one is told it exists", async () => {
    setUp();

    const tag = `Race ${uuidv7()}`;

    const errors = await race([
      () => recordOutcome({ kind: ActivityKind.Call, name: `${tag} same` }),
      () => recordOutcome({ kind: ActivityKind.Call, name: `${tag} SAME` }),
    ]);

    const refused = errors.filter((err) => err !== null);

    equal(refused.length, 1);
    equal(refused[0]!.name, "ValidationError");
    equal(listOutcomes().filter((each) => each.name.toLowerCase() === `${tag} same`.toLowerCase()).length, 1);

    cleanUp(tag);
  });

  test("two admins who move the same outcome at the same moment leave every outcome with a place of its own", async () => {
    setUp();

    const tag = `Race ${uuidv7()}`;
    const first = recordOutcome({ kind: ActivityKind.Call, name: `${tag} a` });
    const second = recordOutcome({ kind: ActivityKind.Call, name: `${tag} b` });
    const third = recordOutcome({ kind: ActivityKind.Call, name: `${tag} c` });

    const errors = await race([
      () => moveOutcome(second.id, -1),
      () => moveOutcome(second.id, 1),
      () => moveOutcome(first.id, 1),
      () => moveOutcome(third.id, -1),
    ]);

    equal(errors.filter((err) => err !== null).map(String), []);

    const calls = listOutcomes().filter((each) => each.kind === ActivityKind.Call);
    const positions = calls.map((each) => each.position);

    equal(new Set(positions).size, positions.length);
    equal(calls.filter((each) => each.name.startsWith(tag)).length, 3);

    cleanUp(tag);
  });

  test("an outcome removed while a call is logged with it is kept for that call, never lost from it", async () => {
    setUp();

    const tag = `Race ${uuidv7()}`;

    for (let round = 0; round < 8; round += 1) {
      const outcome = recordOutcome({ kind: ActivityKind.Call, name: `${tag} ${round}` });
      const about = company();

      const [logged, removed] = await race([
        () => recordActivity({
          kind: ActivityKind.Call,
          loggedByUserId: ADA.id,
          subject: "Racing call",
          outcomeId: outcome.id,
          subjects: [about],
        }),
        () => removeOutcome(outcome.id),
      ]);

      equal(removed, null);

      const kept = listOutcomes().find((each) => each.id === outcome.id);

      if (logged === null) {
        // The call has the outcome, so the outcome was kept and no longer offered.
        assert(kept !== undefined, "the outcome of a logged call is kept");
        equal(kept!.activityCount, 1);
        assert(kept!.archivedAt !== null, "it is no longer offered");
      } else {
        // The outcome was deleted first, and the call was refused in words.
        equal(logged.name, "ValidationError");
        equal(kept, undefined);
      }
    }

    cleanUp(tag);
  });
});
