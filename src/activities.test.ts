import { ForbiddenError, NotFoundError, ValidationError, test, assert, equal, throws, db } from "@elements/app";
import {
  changeActivity,
  countByDay,
  countByKind,
  countByUser,
  deleteActivity,
  findActivity,
  forgetSubject,
  latestActivityAt,
  listActivitiesPage,
  logActivity,
  recordActivity,
  removeActivity,
  updateActivity,
} from "./activities";
import { ActivityKind, addDays, localStamp, stampDay } from "./models";
import { offeredOutcomes } from "./outcomes";
import { ADA, BEN, NO_ID, nameOf, note, record, setUp } from "./test-data";

function outcomeOf(kind: ActivityKind, name: string): string {
  const outcome = offeredOutcomes().find((each) => each.kind === kind && each.name === name);

  assert(outcome !== undefined, `the ${kind} outcome ${name} exists`);

  return outcome!.id;
}

function invalid(call: () => unknown, words: string): void {
  const err = throws(call);

  assert(err instanceof ValidationError, `threw ${err}`);
  assert(err.message.includes(words), `"${err.message}" has "${words}"`);
}

test("activities", () => {
  test("a call is written with its time, people, duration, outcome and every record it is about", () => {
    setUp();

    const person = record("person");
    const deal = record("deal");
    const company = record("company");
    const at = new Date(Date.now() - 86400000);

    const call = recordActivity({
      kind: ActivityKind.Call,
      occurredAt: at,
      loggedByUserId: ADA.id,
      doneByUserId: BEN.id,
      subject: "  Renewal call  ",
      body: "They want a quote by Friday.",
      durationMinutes: 25,
      outcomeId: outcomeOf(ActivityKind.Call, "Connected"),
      subjects: [person, deal, company, person],
    });

    const read = findActivity(call.id);

    equal(read.kind, ActivityKind.Call);
    equal(read.occurredAt.getTime(), at.getTime());
    equal(read.loggedByUserId, ADA.id);
    equal(read.doneByUserId, BEN.id);
    equal(read.subject, "Renewal call");
    equal(read.body, "They want a quote by Friday.");
    equal(read.durationMinutes, 25);
    equal(read.subjects.length, 3);

    for (const subject of [person, deal, company]) {
      assert(read.subjects.some((each) => each.kind === subject.kind && each.id === subject.id), subject.kind);
    }
  });

  test("with no time it happened now, and with no doer the person who logged it did it", () => {
    setUp();

    const before = Date.now();
    const written = recordActivity({
      kind: ActivityKind.Note,
      loggedByUserId: ADA.id,
      subject: "Left a card",
      subjects: [record()],
    });

    assert(written.occurredAt.getTime() >= before - 1000, "the time is now");
    assert(written.occurredAt.getTime() <= Date.now() + 1000, "the time is not after now");
    equal(written.doneByUserId, ADA.id);
    equal(written.body, null);
  });

  test("what is wrong with an activity is refused in words, and nothing is written", () => {
    setUp();

    const company = record();
    const base = { kind: ActivityKind.Call, loggedByUserId: ADA.id, subject: "Call", subjects: [company] };

    invalid(() => recordActivity({ ...base, subject: "   " }), "A subject is required");
    invalid(() => recordActivity({ ...base, subjects: [] }), "at least one record");
    invalid(() => recordActivity({ ...base, subjects: [{ kind: "Big Deal", id: company.id }] }), "one lowercase word");
    invalid(() => recordActivity({ ...base, subjects: [{ kind: "deal", id: "7" }] }), "UUID");
    invalid(() => recordActivity({ ...base, kind: "fax" as ActivityKind }), "a call, a meeting, a note or an email");
    invalid(() => recordActivity({ ...base, durationMinutes: 0 }), "1 minute to 24 hours");
    invalid(() => recordActivity({ ...base, durationMinutes: 1441 }), "1 minute to 24 hours");
    invalid(() => recordActivity({ ...base, kind: ActivityKind.Note, durationMinutes: 5 }), "Only a call or a meeting has a duration");
    invalid(() => recordActivity({ ...base, kind: ActivityKind.Email, outcomeId: outcomeOf(ActivityKind.Call, "Connected") }), "Only a call or a meeting has an outcome");
    invalid(() => recordActivity({ ...base, outcomeId: outcomeOf(ActivityKind.Meeting, "Held") }), "not an outcome of a call");
    invalid(() => recordActivity({ ...base, outcomeId: NO_ID }), "not an outcome of a call");
    invalid(() => recordActivity({ ...base, occurredAt: new Date(Date.now() + 3600000) }), "cannot be after now");

    equal(listActivitiesPage({ subject: company }, 1, 10).total, 0);
  });

  test("a change keeps what it leaves out, and a call that becomes a note loses its duration and outcome", () => {
    setUp();

    const company = record();
    const call = recordActivity({
      kind: ActivityKind.Call,
      loggedByUserId: ADA.id,
      subject: "Intro call",
      body: "Spoke with the owner.",
      durationMinutes: 15,
      outcomeId: outcomeOf(ActivityKind.Call, "Connected"),
      subjects: [company],
    });

    const renamed = changeActivity(call.id, { subject: "First call" });

    equal(renamed.subject, "First call");
    equal(renamed.body, "Spoke with the owner.");
    equal(renamed.durationMinutes, 15);
    equal(renamed.outcomeId, call.outcomeId);
    equal(renamed.occurredAt.getTime(), call.occurredAt.getTime());

    const meeting = changeActivity(call.id, { kind: ActivityKind.Meeting });

    equal(meeting.durationMinutes, 15);
    equal(meeting.outcomeId, null);

    const asNote = changeActivity(call.id, { kind: ActivityKind.Note, body: null });

    equal(asNote.kind, ActivityKind.Note);
    equal(asNote.durationMinutes, null);
    equal(asNote.outcomeId, null);
    equal(asNote.body, null);
  });

  test("a change of the records keeps the rows of the records that stay", () => {
    setUp();

    const company = record("company");
    const person = record("person");
    const deal = record("deal");
    const written = note(company, { subjects: [company, person] });

    const rowOf = () => db.query<{ id: string }>`
      select s.id
      from crmActivities.activitySubjects s
      where
        s.activityId = ${written.id}
        and s.subjectId = ${company.id}
    `.firstOrThrow().id;

    const before = rowOf();
    const changed = changeActivity(written.id, { subjects: [company, deal] });

    equal(changed.subjects.map((each) => each.kind), ["company", "deal"]);
    equal(rowOf(), before);

    invalid(() => changeActivity(written.id, { subjects: [] }), "at least one record");
  });

  test("an unknown id is a NotFoundError", () => {
    setUp();

    assert(throws(() => findActivity(NO_ID)) instanceof NotFoundError, "findActivity");
    assert(throws(() => findActivity("nope")) instanceof NotFoundError, "findActivity of text");
    assert(throws(() => changeActivity(NO_ID, { subject: "x" })) instanceof NotFoundError, "changeActivity");
    assert(throws(() => removeActivity(NO_ID)) instanceof NotFoundError, "removeActivity");
  });

  test("a removed activity is gone with its subject rows", () => {
    setUp();

    const company = record();
    const written = note(company);

    removeActivity(written.id);

    equal(listActivitiesPage({ subject: company }, 1, 10).total, 0);
    equal(db.query`select 1 from crmActivities.activitySubjects where activityId = ${written.id}`.length, 0);
  });

  test("forgetSubject deletes the activities about that record alone and keeps the others", () => {
    setUp();

    const company = record("company");
    const person = record("person");
    const alone = note(company);
    const shared = note(company, { subjects: [company, person] });

    equal(forgetSubject(company), 1);

    assert(throws(() => findActivity(alone.id)) instanceof NotFoundError, "the lone activity is gone");
    equal(findActivity(shared.id).subjects, [person]);
  });

  test("logActivity writes as the current user and refuses with nobody signed in", () => {
    setUp();

    const company = record();
    const logged = logActivity({ kind: ActivityKind.Email, subject: "Sent the proposal", subjects: [company] });

    equal(logged.loggedByUserId, ADA.id);
    equal(logged.doneByUserId, ADA.id);

    setUp({ currentUserId: () => null });

    assert(
      throws(() => logActivity({ kind: ActivityKind.Note, subject: "x", subjects: [company] })) instanceof ForbiddenError,
      "nobody signed in",
    );
  });

  test("a system entry is written by recordActivity alone, and nothing changes it", () => {
    setUp();

    const deal = record("deal");
    const moved = recordActivity({
      kind: ActivityKind.System,
      loggedByUserId: BEN.id,
      subject: "Moved to Proposal by Ben Ortiz",
      subjects: [deal],
    });

    equal(findActivity(moved.id).kind, ActivityKind.System);
    equal(moved.loggedByUserId, BEN.id);

    invalid(() => logActivity({ kind: ActivityKind.System, subject: "x", subjects: [deal] }), "An activity is");
    invalid(() => changeActivity(moved.id, { subject: "Rewritten" }), "cannot be changed");
    invalid(() => updateActivity(moved.id, { subject: "Rewritten" }), "cannot be changed");
    invalid(() => deleteActivity(moved.id), "cannot be changed");
    invalid(() => changeActivity(note(deal).id, { kind: ActivityKind.System }), "An activity is");
    invalid(
      () => recordActivity({
        kind: ActivityKind.System,
        loggedByUserId: ADA.id,
        subject: "x",
        durationMinutes: 5,
        subjects: [deal],
      }),
      "Only a call or a meeting",
    );

    equal(findActivity(moved.id).subject, "Moved to Proposal by Ben Ortiz");

    // The app's own code may take back what it wrote.
    removeActivity(moved.id);
    assert(throws(() => findActivity(moved.id)) instanceof NotFoundError, "removed");
  });

  test("a system entry is no activity of a person: the counts, the latest and the list leave it out", () => {
    setUp();

    // A period of its own, far from the other tests' rows.
    const day = "2020-06-15";
    const deal = record("deal");
    const called = note(deal, { occurredAt: new Date(`${day}T09:00:00`) });

    recordActivity({
      kind: ActivityKind.System,
      occurredAt: new Date(`${day}T15:00:00`),
      loggedByUserId: BEN.id,
      subject: "Marked won",
      subjects: [deal],
    });

    equal(countByKind(day, day), [{ kind: ActivityKind.Note, count: 1 }]);
    equal(countByUser(day, day), [{ userId: ADA.id, count: 1 }]);
    equal(countByDay(day, day), [{ day, count: 1 }]);
    equal(latestActivityAt("deal", [deal.id])[deal.id].getTime(), called.occurredAt.getTime());

    const logged = listActivitiesPage({ subject: deal }, 1, 10);
    const updates = listActivitiesPage({ subject: deal, kind: ActivityKind.System }, 1, 10);

    equal(logged.total, 1);
    equal(logged.rows.map((row) => row.subject), ["Asked about pricing"]);
    equal(updates.total, 1);
    equal(updates.rows.map((row) => row.subject), ["Marked won"]);
  });

  test("the list is the latest first, a page at a time, with names, the outcome and the server's day", () => {
    setUp();

    const company = record();
    const now = Date.now();

    for (let hours = 1; hours <= 5; hours += 1) {
      note(company, { subject: `Note ${hours}`, occurredAt: new Date(now - hours * 3600000) });
    }

    const call = recordActivity({
      kind: ActivityKind.Call,
      occurredAt: new Date(now - 60000),
      loggedByUserId: ADA.id,
      subject: "Latest",
      outcomeId: outcomeOf(ActivityKind.Call, "No answer"),
      subjects: [company],
    });

    const first = listActivitiesPage({ subject: company }, 1, 4);
    const second = listActivitiesPage({ subject: company }, 2, 4);

    equal(first.total, 6);
    equal(first.rows.map((row) => row.subject), ["Latest", "Note 1", "Note 2", "Note 3"]);
    equal(second.rows.map((row) => row.subject), ["Note 4", "Note 5"]);
    equal(first.rows[0].outcomeName, "No answer");
    equal(first.rows[0].labels, [{ ...company, name: nameOf(company) }]);
    equal(`${first.rows[0].occurredOn}T${first.rows[0].occurredTime}`, localStamp(call.occurredAt));
  });

  test("the filters narrow by kind, by who did it, by period and by words", () => {
    setUp();

    const company = record();
    const today = stampDay(localStamp(new Date()));
    const lastWeek = new Date(Date.now() - 7 * 86400000);

    note(company, { subject: "Budget approved for the Harbor rollout", doneByUserId: BEN.id });
    note(company, { subject: "Old note", body: "They asked about onboarding.", occurredAt: lastWeek });
    recordActivity({ kind: ActivityKind.Meeting, loggedByUserId: ADA.id, subject: "Kickoff", subjects: [company] });

    const subjects = (filter: object) => {
      return listActivitiesPage({ subject: company, ...filter }, 1, 10).rows.map((row) => row.subject).sort();
    };

    equal(subjects({ kind: ActivityKind.Meeting }), ["Kickoff"]);
    equal(subjects({ doneByUserId: BEN.id }), ["Budget approved for the Harbor rollout"]);
    equal(subjects({ fromOn: addDays(today, -1) }), ["Budget approved for the Harbor rollout", "Kickoff"]);
    equal(subjects({ toOn: addDays(today, -2) }), ["Old note"]);
    equal(subjects({ search: "harbor budget" }), ["Budget approved for the Harbor rollout"]);
    equal(subjects({ search: "onboard" }), ["Old note"]);
    equal(subjects({ search: "nothing-like-this" }), []);
    equal(subjects({ search: "  ' & | ! ( ) :* " }).length, 3);
  });

  test("latestActivityAt reads the latest of each of many records in one call", () => {
    setUp();

    const deals = Array.from({ length: 300 }, () => record("deal"));
    const now = Date.now();
    const company = record("company");

    for (let at = 0; at < 200; at += 1) {
      note(deals[at], { occurredAt: new Date(now - (at + 2) * 60000) });
    }

    const newest = note(deals[0], { subjects: [deals[0], company], occurredAt: new Date(now - 30000) });
    const latest = latestActivityAt("deal", deals.map((deal) => deal.id));

    equal(Object.keys(latest).length, 200);
    equal(latest[deals[0].id].getTime(), newest.occurredAt.getTime());
    equal(latest[deals[199].id].getTime(), now - 201 * 60000);
    equal(latest[deals[250].id], undefined);
    equal(latestActivityAt("company", [company.id])[company.id].getTime(), newest.occurredAt.getTime());
    equal(latestActivityAt("person", [company.id]), {});
    equal(latestActivityAt("deal", []), {});
  });

  test("the counts of a period are by kind, by person and by day, with a row for an empty day", () => {
    setUp();

    // A period of its own, far from the other tests' rows.
    const day = "2021-03-10";
    const company = record();

    note(company, { occurredAt: new Date(`${day}T09:00:00`) });
    note(company, { occurredAt: new Date(`${day}T23:30:00`), doneByUserId: BEN.id });
    note(company, { occurredAt: new Date("2021-03-12T00:10:00") });
    recordActivity({
      kind: ActivityKind.Call,
      occurredAt: new Date("2021-03-12T10:00:00"),
      loggedByUserId: ADA.id,
      subject: "Call",
      subjects: [company],
    });

    equal(countByKind(day, "2021-03-12"), [
      { kind: ActivityKind.Note, count: 3 },
      { kind: ActivityKind.Call, count: 1 },
    ]);

    equal(countByUser(day, "2021-03-12"), [
      { userId: ADA.id, count: 3 },
      { userId: BEN.id, count: 1 },
    ]);

    equal(countByDay(day, "2021-03-12"), [
      { day: "2021-03-10", count: 2 },
      { day: "2021-03-11", count: 0 },
      { day: "2021-03-12", count: 2 },
    ]);

    equal(countByKind(day, day), [{ kind: ActivityKind.Note, count: 2 }]);
  });

  test("kinds with the same count are in the order of ActivityKind", () => {
    setUp();

    const day = "2021-04-06";
    const company = record();
    const logged = Object.values(ActivityKind).filter((kind) => kind !== ActivityKind.System);

    // Written in the reverse order, so the order of the rows is not the answer.
    for (const kind of [...logged].reverse()) {
      recordActivity({
        kind,
        occurredAt: new Date(`${day}T10:00:00`),
        loggedByUserId: ADA.id,
        subject: `A ${kind}`,
        subjects: [company],
      });
    }

    equal(countByKind(day, day).map((row) => row.kind), logged);
    equal(logged, [ActivityKind.Call, ActivityKind.Meeting, ActivityKind.Note, ActivityKind.Email]);
  });
});
