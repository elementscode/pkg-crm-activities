import { test, assert, equal } from "@elements/app";
import { recordActivity } from "./activities";
import { ACTIVITIES_PAGE_SIZE } from "./configure";
import { ActivityKind, CrmActivitiesAction, TimelineChange, TimelineChangeKind, addDays, localStamp, stampDay } from "./models";
import { offeredOutcomes } from "./outcomes";
import activitiesLoad from "./pages/activities";
import { Activities } from "./pages/activities/template";
import outcomesLoad from "./pages/outcomes";
import { Outcomes } from "./pages/outcomes/template";
import { ActivityTimeline } from "./templates/activity-timeline";
import { loadTimeline } from "./timeline";
import { ADA, BEN, RESPONSE, nameOf, note, record, request, setUp } from "./test-data";

/* The addresses an app's pages pass to the templates. Each has a start no
   template writes. */
const LINKS = {
  subject: (kind: string, id: string) => `/y-${kind}/${id}`,
};

/* Every href of a page. */
function hrefs(page: string): string[] {
  return [...page.matchAll(/href=['"]([^'"]*)['"]/g)].map((match) => match[1]);
}

/* A page without the comments the renderer leaves between pieces of text. */
function clean(page: string): string {
  return page.replace(/<!--.*?-->/g, "");
}

/* A word no other test's rows have, so a search finds this test's rows alone. */
function word(): string {
  return `w${Math.random().toString(36).slice(2, 12)}`;
}

test("pages", () => {
  test("the activities page lists a page of what was logged and reads its filters from the query", () => {
    setUp();

    const tag = word();
    const company = record();

    note(company, { subject: `${tag} note by Ada` });
    note(company, { subject: `${tag} note by Ben`, doneByUserId: BEN.id });
    recordActivity({
      kind: ActivityKind.Call,
      loggedByUserId: ADA.id,
      subject: `${tag} call`,
      outcomeId: offeredOutcomes().find((each) => each.kind === ActivityKind.Call)!.id,
      subjects: [company],
    });
    note(company, { subject: `${tag} old note`, occurredAt: new Date(Date.now() - 40 * 86400000) });

    const all = activitiesLoad(request({}, { q: tag }), RESPONSE);

    equal(all.title, "Activities");
    equal(all.total, 4);
    equal(all.page, 1);
    equal(all.pageSize, ACTIVITIES_PAGE_SIZE);
    equal(all.today, stampDay(localStamp(new Date())));
    equal(all.filter, { kind: "", person: "", period: "", q: tag });
    equal(all.rows[0].labels, [{ ...company, name: nameOf(company) }]);

    const subjects = (query: Record<string, string>) => {
      return activitiesLoad(request({}, { q: tag, ...query }), RESPONSE).rows.map((row) => row.subject).sort();
    };

    equal(subjects({ kind: "call" }), [`${tag} call`]);
    equal(subjects({ person: BEN.id }), [`${tag} note by Ben`]);
    equal(subjects({ period: "30" }).length, 3);
    equal(subjects({ period: "today" }).length <= 3, true);
    equal(subjects({ period: "year" }).length >= 3, true);

    // What is not a filter is no filter.
    const loose = activitiesLoad(request({}, { q: tag, kind: "fax", person: "me", period: "decade" }), RESPONSE);

    equal(loose.total, 4);
    equal(loose.filter, { kind: "", person: "", period: "", q: tag });
  });

  test("a page past the last shows the last page", () => {
    setUp();

    const tag = word();

    note(record(), { subject: `${tag} only` });

    const data = activitiesLoad(request({}, { q: tag, page: "9" }), RESPONSE);

    equal(data.page, 1);
    equal(data.rows.length, 1);
  });

  test("the activities page draws its entries by day with the app's links and no other address", () => {
    setUp();

    const tag = word();
    const company = record("company");
    const deal = record("deal");
    const today = stampDay(localStamp(new Date()));

    note(company, { subject: `${tag} today`, subjects: [company, deal], body: "Line one.\nLine two." });
    note(company, { subject: `${tag} last week`, occurredAt: new Date(`${addDays(today, -7)}T10:00:00`) });

    const data = activitiesLoad(request({}, { q: tag }), RESPONSE);
    const page = clean(new Activities({ data, links: LINKS }).toHtml());

    assert(page.includes(`${tag} today`), "the entry is drawn");
    assert(page.includes("Line one.\nLine two."), "the body keeps its line break");
    assert(page.includes(">Today<") || page.includes(">Yesterday<"), "a day is named");
    assert(page.includes("2 activities"), "the count is drawn");
    assert(hrefs(page).includes(`/y-company/${company.id}`), "a record is a link the app gave");
    assert(hrefs(page).includes(`/y-deal/${deal.id}`), "each record is a link");

    for (const href of hrefs(page)) {
      assert(href.startsWith("/y-") || href.startsWith("?") || href.startsWith("#"), `${href} is the app's or relative`);
    }
  });

  test("a record the app has no page for is text, and the page says when nothing matches", () => {
    setUp();

    const tag = word();
    const company = record("company");

    note(company, { subject: `${tag} note` });

    const data = activitiesLoad(request({}, { q: tag }), RESPONSE);
    const page = clean(new Activities({ data, links: { subject: () => null } }).toHtml());

    assert(page.includes(nameOf(company)), "the name is drawn");
    equal(hrefs(page).some((href) => href.includes(company.id)), false);

    const none = activitiesLoad(request({}, { q: `${tag}zz` }), RESPONSE);
    const empty = clean(new Activities({ data: none, links: LINKS }).toHtml());

    assert(empty.includes("No activities match"), "the filtered empty state");
  });

  test("the outcomes page lists calls and meetings and draws no link", () => {
    setUp();

    const data = outcomesLoad(request(), RESPONSE);
    const page = clean(new Outcomes({ data }).toHtml());

    equal(data.title, "Activity Outcomes");
    assert(page.includes("Call outcomes"), "the calls");
    assert(page.includes("Meeting outcomes"), "the meetings");
    assert(page.includes("Left voicemail"), "an outcome");
    equal(hrefs(page), []);
  });

  test("a timeline draws its entries with the app's links, the other records and no other address", () => {
    setUp();

    const person = record("person");
    const company = record("company");

    note(person, { subject: "Timeline note", subjects: [person, company] });

    const data = loadTimeline(person);
    const page = clean(new ActivityTimeline({
      data,
      links: LINKS,
      related: [{ ...company, name: "The Company" }],
    }).toHtml());

    assert(page.includes("Timeline note"), "the entry is drawn");
    assert(page.includes("Log activity"), "the log form is drawn");
    assert(page.includes("Also about"), "the related records are offered");
    assert(page.includes("No earlier activity."), "the end of the timeline");
    equal(page.includes("Next step"), false);
    equal(hrefs(page), [`/y-company/${company.id}`]);
  });

  test("a timeline draws a record the person may not read as its kind, with no link, name or id", () => {
    setUp();

    const person = record("person");
    const company = record("company");
    const secret = record("deal");

    note(person, { subject: "Shared note", subjects: [person, company, secret] });
    setUp({ authorize: (action, about) => about.subject?.id !== secret.id });

    const page = new ActivityTimeline({ data: loadTimeline(person), links: LINKS }).toHtml();

    assert(clean(page).includes("Shared note"), "the entry is drawn");
    assert(clean(page).includes(">Deal<"), "the record is its kind");
    equal(hrefs(page), [`/y-company/${company.id}`], "the readable record is the one link");
    equal(page.includes(secret.id), false, "its id is nowhere in the page");
    equal(page.includes(nameOf(secret)), false, "and neither is its name");
  });

  test("a system entry is one quiet line with no buttons, and the timeline then offers to hide them", () => {
    setUp();

    const deal = record("deal");

    note(deal, { subject: "A person's note" });

    const plain = clean(new ActivityTimeline({ data: loadTimeline(deal), links: LINKS }).toHtml());

    equal(plain.includes("Show updates"), false);

    recordActivity({
      kind: ActivityKind.System,
      loggedByUserId: ADA.id,
      subject: "Moved to Proposal by Ada Park",
      subjects: [deal],
    });

    const page = clean(new ActivityTimeline({ data: loadTimeline(deal), links: LINKS }).toHtml());

    assert(page.includes("Moved to Proposal by Ada Park"), "the system entry is drawn");
    assert(page.includes("is-system"), "as a quiet line");
    assert(page.includes("Show updates"), "the checkbox that hides them");
    equal(page.split("Edit A person").length - 1, 1);
    equal(page.includes("Edit Moved to Proposal"), false);
    equal(page.includes("Delete Moved to Proposal"), false);
    equal(page.includes("Update ·"), false);
  });

  test("a timeline takes the page's onChange, and drawing it tells the page nothing", () => {
    setUp({ createFollowUp: () => {} });

    const deal = record("deal");
    const told: TimelineChange[] = [];

    note(deal, { subject: "Before the page" });

    const page = clean(new ActivityTimeline({
      data: loadTimeline(deal),
      links: LINKS,
      onChange: (change: TimelineChange) => told.push(change),
    }).toHtml());

    // The function is called in the browser after a log, a change or a
    // delete is saved. What it is given has these three members.
    const logged: TimelineChange = {
      kind: TimelineChangeKind.Logged,
      entry: loadTimeline(deal).entries.toArray()[0],
      followUp: { title: "Call back", dueOn: "2026-12-30" },
    };

    assert(page.includes("Before the page"), "the timeline is drawn");
    equal(told, []);
    equal(Object.values(TimelineChangeKind), ["logged", "changed", "deleted"]);
    equal(logged.entry.subject, "Before the page");
  });

  test("the activities page leaves the system entries out until its kind filter asks for them", () => {
    setUp();

    const company = record();
    const text = word();

    note(company, { subject: `Note ${text}` });
    recordActivity({
      kind: ActivityKind.System,
      loggedByUserId: ADA.id,
      subject: `Marked won ${text}`,
      subjects: [company],
    });

    const every = activitiesLoad(request({}, { q: text }), RESPONSE);
    const updates = activitiesLoad(request({}, { q: text, kind: "system" }), RESPONSE);

    equal(every.rows.map((row) => row.subject), [`Note ${text}`]);
    equal(updates.filter.kind, "system");
    equal(updates.rows.map((row) => row.subject), [`Marked won ${text}`]);

    const page = clean(new Activities({ data: updates, links: LINKS }).toHtml());

    assert(page.includes("Updates"), "the choice");
    assert(page.includes("1 update"), "counted as an update");
  });

  test("a timeline with no activity says so, and a person who may not log has no form", () => {
    setUp({ authorize: (action) => action !== CrmActivitiesAction.Log });

    const data = loadTimeline(record("deal"));
    const page = clean(new ActivityTimeline({ data, links: LINKS }).toHtml());

    assert(page.includes("No activity yet"), "the empty state");
    equal(page.includes("Log activity"), false);
    equal(hrefs(page), []);
  });

  test("with a createFollowUp hook the log form has the next step fields", () => {
    setUp({ createFollowUp: () => {} });

    const page = clean(new ActivityTimeline({ data: loadTimeline(record("deal")), links: LINKS }).toHtml());

    assert(page.includes("Next step"), "the next step");
    assert(page.includes("Due"), "its day");
  });
});
