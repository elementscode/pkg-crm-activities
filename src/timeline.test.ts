import { AuthError, ForbiddenError, NotFoundError, ValidationError, test, assert, equal, throws, db, uuidv7 } from "@elements/app";
import { findActivity, listActivitiesPage, recordActivity, updateActivity } from "./activities";
import { TIMELINE_PAGE_SIZE } from "./configure";
import {
  ActivityKind,
  CrmActivitiesAction,
  CrmActivitiesRequest,
  FollowUpRequest,
  SubjectRef,
  TimelineEntry,
  localStamp,
  peopleKey,
  stampDay,
  stampTime,
  subjectKey,
} from "./models";
import { offeredOutcomes } from "./outcomes";
import { loadTimeline, timelineDetails, timelineEntries } from "./timeline";
import { ADA, BEN, nameOf, note, record, setUp } from "./test-data";

/* What a timeline's log form sends: a row with the id the browser made and
   the day and time the form shows. */
function typed(fields: Partial<TimelineEntry> = {}): Partial<TimelineEntry> {
  const now = localStamp(new Date());

  return {
    id: uuidv7(),
    kind: ActivityKind.Note,
    occurredOn: stampDay(now),
    occurredTime: stampTime(now),
    subject: "Typed on the timeline",
    body: null,
    durationMinutes: null,
    outcomeId: null,
    subjects: [],
    ...fields,
  };
}

function subjectsOf(rows: TimelineEntry[]): string[] {
  return rows.map((row) => row.subject);
}

/* An authorize hook of a person who may read and log on one record only.
   Change names no record, so it is allowed. */
function only(mine: SubjectRef): (action: CrmActivitiesAction, about: CrmActivitiesRequest) => boolean {
  return (action, about) => about.subject === undefined || about.subject.id === mine.id;
}

/* The activities on a record's timeline, read from the tables. */
function storedOn(subject: SubjectRef): { subject: string; loggedByUserId: string }[] {
  return db.query<{ subject: string; loggedByUserId: string }>`
    select
      a.subject,
      a.loggedByUserId
    from crmActivities.activitySubjects s
    join crmActivities.activities a on a.id = s.activityId
    where
      s.subjectKind = ${subject.kind}
      and s.subjectId = ${subject.id}
    order by a.subject
  `.all();
}

test("timeline", () => {
  test("a timeline loads the latest activities of its record, and only of its record", () => {
    setUp();

    const company = record("company");
    const other = record("company");
    const now = Date.now();

    for (let minutes = 1; minutes <= TIMELINE_PAGE_SIZE + 5; minutes += 1) {
      note(company, { subject: `Note ${minutes}`, occurredAt: new Date(now - minutes * 60000) });
    }

    note(other, { subject: "Elsewhere" });

    const data = loadTimeline(company);
    const rows = data.entries.toArray();

    equal(rows.length, TIMELINE_PAGE_SIZE);
    equal(data.entries.hasMore, true);
    equal(rows[0].subject, "Note 1");
    equal(rows[TIMELINE_PAGE_SIZE - 1].subject, `Note ${TIMELINE_PAGE_SIZE}`);
    assert(rows.every((row) => row.subjectKind === company.kind && row.subjectId === company.id), "every row is the record's");
    equal(data.subject, company);
    equal(data.currentUserId, ADA.id);
    equal(data.canLog, true);
    equal(data.canFollowUp, false);
    equal(data.users, [ADA, BEN]);
    equal(data.now, localStamp(new Date()));
  });

  test("a row has the activity, its outcome's name, its records and its day and time on the server's clock", () => {
    setUp();

    const person = record("person");
    const deal = record("deal");
    const outcome = offeredOutcomes().find((each) => each.kind === ActivityKind.Call)!;
    const at = new Date(Date.now() - 3 * 86400000);

    const call = note(person, {
      kind: ActivityKind.Call,
      occurredAt: at,
      doneByUserId: BEN.id,
      body: "Two lines.\nOf text.",
      durationMinutes: 40,
      outcomeId: outcome.id,
      subjects: [person, deal],
    });

    const data = loadTimeline(person);
    const row = data.entries.toArray()[0];

    equal(row.activityId, call.id);
    equal(row.kind, ActivityKind.Call);
    equal(row.occurredAt.getTime(), at.getTime());
    equal(`${row.occurredOn}T${row.occurredTime}`, localStamp(at));
    equal(row.loggedByUserId, ADA.id);
    equal(row.doneByUserId, BEN.id);
    equal(row.body, "Two lines.\nOf text.");
    equal(row.durationMinutes, 40);
    equal(row.outcomeName, outcome.name);
    equal(row.subjects, [person], "a row names the timeline's own record alone");
    equal(row.otherSubjects, 1);
    equal(data.details.about[row.id], [deal], "the other record comes with the details");
    equal(data.details.names[subjectKey(deal)], nameOf(deal));
    equal(data.details.changeable[peopleKey(row)], true);

    // The same activity is a row of the deal's timeline, under another id.
    const onDeal = loadTimeline(deal).entries.toArray()[0];

    equal(onDeal.activityId, call.id);
    assert(onDeal.id !== row.id, "each record has its own row");
  });

  test("an entry sent through the view is logged as the current user under the id the browser made", () => {
    setUp();

    const person = record("person");
    const company = record("company");
    const data = loadTimeline(person);
    const sent = typed({ subject: "  Met at the trade show ", body: " Wants a demo. ", subjects: [company] });
    const before = Date.now();

    data.entries.insert(sent);

    const row = loadTimeline(person).entries.toArray()[0];

    equal(row.id, sent.id);
    equal(row.subject, "Met at the trade show");
    equal(row.body, "Wants a demo.");
    equal(row.loggedByUserId, ADA.id);
    equal(row.doneByUserId, ADA.id);
    assert(row.occurredAt.getTime() >= before - 1000, "a time of this minute is now");
    equal(loadTimeline(company).entries.toArray()[0].activityId, row.activityId);
  });

  test("an entry with an earlier day and time happened then, on the server's clock", () => {
    setUp();

    const person = record("person");
    const data = loadTimeline(person);
    const sent = typed({ occurredOn: "2026-03-09", occurredTime: "16:45", doneByUserId: BEN.id });

    data.entries.insert(sent);

    const stored = db.query<{ occurredAt: Date; doneByUserId: string }>`
      select
        a.occurredAt,
        a.doneByUserId
      from crmActivities.activities a
      join crmActivities.activitySubjects s on s.activityId = a.id
      where s.id = ${sent.id}
    `.firstOrThrow();

    equal(stored.occurredAt.getTime(), new Date("2026-03-09T16:45:00").getTime());
    equal(stored.doneByUserId, BEN.id);
  });

  test("an entry that cannot be written is refused in words, and nothing is written", () => {
    setUp();

    const person = record("person");
    const data = loadTimeline(person);

    const refused = (fields: Partial<TimelineEntry>, words: string) => {
      const err = throws(() => data.entries.insert(typed(fields)));

      assert(err instanceof ValidationError, `threw ${err}`);
      assert(err.message.includes(words), `"${err.message}" has "${words}"`);
    };

    refused({ subject: "  " }, "A subject is required");
    refused({ occurredOn: "2026-02-30" }, "a day and a time");
    refused({ occurredTime: "25:00" }, "a day and a time");
    refused({ occurredOn: "2099-01-01", occurredTime: "09:00" }, "cannot be after now");
    refused({ durationMinutes: 30 }, "Only a call or a meeting has a duration");
    refused({ followUp: { title: "Call back", dueOn: "2026-12-28" } }, "takes no next steps");

    equal(loadTimeline(person).entries.toArray().length, 0);

    const open = loadTimeline(person).entries;

    setUp({ currentUserId: () => null });

    assert(throws(() => loadTimeline(person)) instanceof AuthError, "nobody signed in reads no timeline");
    assert(throws(() => open.insert(typed())) instanceof AuthError, "nobody signed in logs nothing");
  });

  test("a next step is given to the app's hook with the activity, in plain values", () => {
    const given: FollowUpRequest[] = [];

    setUp({ createFollowUp: (followUp) => given.push(followUp) });

    const deal = record("deal");
    const data = loadTimeline(deal);
    const sent = typed({ doneByUserId: BEN.id, followUp: { title: " Send the quote ", dueOn: "2026-12-28" } });

    equal(data.canFollowUp, true);
    data.entries.insert(sent);

    equal(given.length, 1);
    equal(given[0].title, "Send the quote");
    equal(given[0].dueOn, "2026-12-28");
    equal(given[0].userId, BEN.id);
    equal(given[0].activity.subjects, [deal]);
    equal(given[0].activity.id, loadTimeline(deal).entries.toArray()[0].activityId);

    const bad = throws(() => data.entries.insert(typed({ followUp: { title: "x", dueOn: "Friday" } })));

    assert(bad instanceof ValidationError, `threw ${bad}`);
    equal(given.length, 1);
  });

  test("a createFollowUp hook that throws undoes the activity", () => {
    setUp({
      createFollowUp: () => {
        throw new Error("the tasks are closed");
      },
    });

    const deal = record("deal");
    const data = loadTimeline(deal);
    const err = throws(() => data.entries.insert(typed({ followUp: { title: "Call back", dueOn: "2026-12-28" } })));

    assert(String(err.message).includes("the tasks are closed"), `threw ${err}`);
    equal(listActivitiesPage({ subject: deal }, 1, 10).total, 0);
  });

  test("a change through the view is saved, and the time stays to the second while its minute is not changed", () => {
    setUp();

    const person = record("person");
    const company = record("company");
    const deal = record("deal");
    const at = new Date(Date.now() - 86400000 + 12345);
    const written = note(person, { occurredAt: at, subjects: [person, company] });
    const data = loadTimeline(person);
    const row = data.entries.toArray()[0];

    data.entries.update({ ...row, subject: "Changed", body: "Now with a body", subjects: [deal] });

    const changed = findActivity(written.id);

    equal(changed.subject, "Changed");
    equal(changed.body, "Now with a body");
    equal(changed.occurredAt.getTime(), at.getTime());
    equal(changed.subjects.map((each) => each.kind).sort(), ["deal", "person"]);
    equal(loadTimeline(person).entries.toArray()[0].id, row.id);
    equal(loadTimeline(company).entries.toArray().length, 0);
    equal(loadTimeline(deal).entries.toArray().length, 1);

    data.entries.update({ ...row, subject: "Changed", subjects: [deal], occurredOn: "2026-01-05", occurredTime: "08:15" });

    equal(findActivity(written.id).occurredAt.getTime(), new Date("2026-01-05T08:15:00").getTime());
  });

  test("a delete through the view takes the activity off every timeline it was on", () => {
    setUp();

    const person = record("person");
    const company = record("company");

    note(person, { subjects: [person, company] });

    const data = loadTimeline(person);

    data.entries.delete(data.entries.toArray()[0]);

    equal(loadTimeline(person).entries.toArray().length, 0);
    equal(loadTimeline(company).entries.toArray().length, 0);
  });

  test("a system entry is on the timeline, and a view cannot log, change or delete one", () => {
    setUp();

    const deal = record("deal");

    recordActivity({
      kind: ActivityKind.System,
      loggedByUserId: ADA.id,
      subject: "Marked won",
      subjects: [deal],
    });

    const data = loadTimeline(deal);
    const [system] = data.entries.toArray();

    equal(system.kind, ActivityKind.System);
    equal(data.details.changeable, {});

    const refusals = [
      throws(() => data.entries.insert(typed({ kind: ActivityKind.System }))),
      throws(() => data.entries.update({ ...system, subject: "Rewritten" })),
      throws(() => data.entries.delete(system)),
    ];

    for (const err of refusals) {
      assert(err instanceof ValidationError, `threw ${err}`);
    }

    equal(subjectsOf(loadTimeline(deal).entries.toArray()), ["Marked won"]);
  });

  test("a view cannot change or delete a row of another record's timeline", () => {
    setUp();

    const person = record("person");
    const other = record("person");

    note(other, { subject: "Theirs" });

    const theirs = loadTimeline(other).entries.toArray()[0];
    const mine = loadTimeline(person);
    const forged = { ...theirs, subjectKind: person.kind, subjectId: person.id, subject: "Forged" };

    assert(throws(() => mine.entries.update(forged)) instanceof NotFoundError, "update");
    assert(throws(() => mine.entries.delete(forged)) instanceof NotFoundError, "delete");
    equal(subjectsOf(loadTimeline(other).entries.toArray()), ["Theirs"]);
  });

  test("a rep changes the entries they logged and a manager anyone's, by what the hook is given", () => {
    const asked: string[] = [];
    let me = ADA.id;

    setUp({
      currentUserId: () => me,
      authorize: (action, about) => {
        if (action !== CrmActivitiesAction.Change) {
          return true;
        }

        asked.push(`${about.activity?.loggedByUserId}:${about.activity?.doneByUserId}`);

        return about.activity?.loggedByUserId === me;
      },
    });

    const company = record();

    note(company, { subject: "Ada's" });
    note(company, { subject: "Ben's", loggedByUserId: BEN.id, occurredAt: new Date(Date.now() - 7200000) });

    const data = loadTimeline(company);
    const [adas, bens] = data.entries.toArray();

    equal(data.details.changeable[peopleKey(adas)], true);
    equal(data.details.changeable[peopleKey(bens)], false);
    assert(asked.includes(`${BEN.id}:${BEN.id}`), "the hook is given who logged it and who did it");

    data.entries.update({ ...adas, subject: "Ada's, changed" });

    assert(throws(() => data.entries.update({ ...bens, subject: "Taken over" })) instanceof ForbiddenError, "update");
    assert(throws(() => data.entries.delete(bens)) instanceof ForbiddenError, "delete");
    equal(subjectsOf(loadTimeline(company).entries.toArray()), ["Ada's, changed", "Ben's"]);

    me = BEN.id;

    loadTimeline(company).entries.delete(bens);
    equal(subjectsOf(loadTimeline(company).entries.toArray()), ["Ada's, changed"]);
  });

  test("a person the hook refuses a record gets no timeline of it, and logs nothing on it", () => {
    const secret = record("deal");
    const open = record("deal");
    const asked: SubjectRef[] = [];

    setUp({
      authorize: (action, about) => {
        if (about.subject) {
          asked.push(about.subject);
        }

        return about.subject?.id !== secret.id;
      },
    });

    note(secret, { subject: "Private" });

    const view = loadTimeline(open);

    assert(throws(() => loadTimeline(secret)) instanceof ForbiddenError, "the timeline is refused");
    assert(throws(() => timelineDetails(secret, [])) instanceof ForbiddenError, "its details are refused");
    assert(asked.some((each) => each.id === secret.id && each.kind === "deal"), "the hook is given the record");

    // A row that names the refused record cannot be sent through another record's view.
    const err = throws(() => view.entries.insert(typed({ subjectKind: secret.kind, subjectId: secret.id })));

    assert(err !== undefined, "an entry for another record is refused");
    equal(listActivitiesPage({ subject: secret }, 1, 10).total, 1);
    equal(subjectsOf(view.entries.toArray()).includes("Private"), false);
  });

  test("a timeline names another record only when the person may read it, and asks once for each record", () => {
    setUp();

    const mine = record("company");
    const deal = record("deal");
    const secret = record("deal");

    note(mine, { subjects: [mine, deal, secret] });
    note(mine, { subject: "Second", subjects: [mine, secret] });

    const asked: string[] = [];

    // A person who reads every record but one.
    setUp({
      authorize: (action, about) => {
        if (action !== CrmActivitiesAction.Read || about.subject === undefined) {
          return true;
        }

        asked.push(about.subject.id);

        return about.subject.id !== secret.id;
      },
    });

    const data = loadTimeline(mine);

    equal(data.details.names[subjectKey(mine)], nameOf(mine));
    equal(data.details.names[subjectKey(deal)], nameOf(deal));
    equal(data.details.names[subjectKey(secret)], undefined, "a record the person may not read has no name");
    equal(Object.values(data.details.names).includes(nameOf(secret)), false);
    equal(asked.filter((id) => id === secret.id).length, 1, "two rows name it and the hook is asked once");
    equal(asked.filter((id) => id === deal.id).length, 1);

    const rows = data.entries.toArray();
    const later = timelineDetails(mine, rows.map((row) => row.id));

    equal(later.names[subjectKey(deal)], nameOf(deal));
    equal(later.names[subjectKey(secret)], undefined, "timelineDetails is the same");

    // Nothing the browser is given says which record it is: not the page's
    // data, not the rows the live view sends, not what a write answers.
    const both = rows.find((row) => row.otherSubjects === 2)!;
    const second = rows.find((row) => row.otherSubjects === 1)!;

    equal(data.details.about[both.id].map((each) => each.id).sort(), [deal.id, null].sort(), "one by its id, one with none");

    equal(data.details.about[second.id], [{ kind: "deal", id: null }], "its kind and nothing else");
    equal(later.about[second.id], [{ kind: "deal", id: null }]);

    const live = db.query(timelineEntries.config.select!({ subjectKind: mine.kind, subjectId: mine.id })).all();
    const changed = data.entries.update({ ...second, subject: "Renamed", subjects: [mine] });
    const added = data.entries.insert({ ...typed(), subject: "Added" });

    const sent = JSON.stringify([
      data.subject,
      rows,
      data.details,
      later,
      live,
      changed,
      added,
      loadTimeline(mine).entries.toArray(),
      loadTimeline(mine).details,
    ]);

    assert(sent.includes(deal.id), "the record the person may read is there");
    assert(!sent.includes(secret.id), "the id of the record the person may not read is nowhere in what is sent");
    assert(!sent.includes(nameOf(secret)), "and neither is its name");

    // The person's change keeps the record they could not see.
    equal(findActivity(second.activityId).subjects.some((each) => each.id === secret.id), true);
    equal(findActivity(second.activityId).subject, "Renamed");
  });

  test("timelineDetails names the records of the rows asked for and leaves out rows of other timelines", () => {
    setUp({ authorize: (action, about) => action !== CrmActivitiesAction.Change });

    const person = record("person");
    const deal = record("deal");
    const other = record("person");
    const elsewhere = record("deal");

    note(person, { subjects: [person, deal] });
    note(other, { subjects: [other, elsewhere] });

    const mine = loadTimeline(person).entries.toArray()[0];
    const theirs = loadTimeline(other).entries.toArray()[0];
    const details = timelineDetails(person, [mine.id, theirs.id]);

    equal(details.names[subjectKey(deal)], nameOf(deal));
    equal(details.names[subjectKey(elsewhere)], undefined);
    equal(details.changeable, { [peopleKey(mine)]: false });
    equal(timelineDetails(person, []), { names: {}, changeable: {}, about: {} });
  });

  test("an entry that names a record the person cannot log on is refused, and neither record gets it", () => {
    const mine = record("deal");
    const theirs = record("deal");

    setUp({ authorize: only(mine) });

    const view = loadTimeline(mine).entries;
    const err = throws(() => view.insert(typed({ subjects: [theirs] })));

    assert(err instanceof ForbiddenError, `threw ${err}`);
    equal(storedOn(mine), []);
    equal(storedOn(theirs), []);

    // The same row with the timeline's own record alone is written, on that record only.
    view.insert(typed({ subjects: [mine] }));

    equal(storedOn(mine).map((row) => row.subject), ["Typed on the timeline"]);
    equal(storedOn(theirs), []);
  });

  test("an entry that carries another person as its logger is stored with the current user", () => {
    setUp();

    const deal = record("deal");
    const sent = typed({ loggedByUserId: BEN.id });

    loadTimeline(deal).entries.insert(sent);

    equal(storedOn(deal).map((row) => row.loggedByUserId), [ADA.id]);
  });

  test("a person allowed one record cannot change or delete an entry of another through their own timeline", () => {
    const mine = record("deal");
    const theirs = record("deal");

    setUp();
    note(theirs, { subject: "Theirs" });

    const row = loadTimeline(theirs).entries.toArray()[0];

    setUp({ authorize: only(mine) });

    const view = loadTimeline(mine).entries;
    const forged = { ...row, subjectKind: mine.kind, subjectId: mine.id, subject: "Forged", subjects: [mine] };
    const before = storedOn(theirs);

    assert(throws(() => view.update(forged)) instanceof NotFoundError, "update");
    assert(throws(() => view.delete(forged)) instanceof NotFoundError, "delete");
    equal(storedOn(theirs), before);
    equal(before.map((each) => each.subject), ["Theirs"]);
    equal(storedOn(mine), []);
  });

  test("a change cannot put an entry on the timeline of a record the person cannot log on", () => {
    const mine = record("deal");
    const theirs = record("deal");

    setUp({ authorize: only(mine) });

    const written = note(mine, { subject: "Mine" });
    const view = loadTimeline(mine).entries;
    const row = view.toArray()[0];

    const byView = throws(() => view.update({ ...row, subject: "Spread", subjects: [mine, theirs] }));
    const byCall = throws(() => updateActivity(written.id, { subject: "Spread", subjects: [mine, theirs] }));

    assert(byView instanceof ForbiddenError, `the view threw ${byView}`);
    assert(byCall instanceof ForbiddenError, `updateActivity threw ${byCall}`);
    equal(storedOn(mine).map((each) => each.subject), ["Mine"]);
    equal(storedOn(theirs), []);

    // A change that keeps the records the entry already has asks for no record.
    view.update({ ...row, subject: "Renamed", subjects: [mine] });

    equal(storedOn(mine).map((each) => each.subject), ["Renamed"]);
  });

  test("a person allowed one record reads no entry of another, by its record or by its id", () => {
    const mine = record("deal");
    const theirs = record("deal");

    setUp();
    note(theirs, { subject: "Theirs" });

    const row = loadTimeline(theirs).entries.toArray()[0];

    setUp({ authorize: only(mine) });

    assert(throws(() => loadTimeline(theirs)) instanceof ForbiddenError, "the timeline");
    assert(throws(() => timelineDetails(theirs, [row.id])) instanceof ForbiddenError, "its details");
    equal(timelineDetails(mine, [row.id]), { names: {}, changeable: {}, about: {} });
    equal(loadTimeline(mine).entries.toArray(), []);
  });
});
