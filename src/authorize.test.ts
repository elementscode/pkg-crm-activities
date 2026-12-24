import { AuthError, ForbiddenError, NotFoundError, test, assert, equal, throws, db, uuidv7 } from "@elements/app";
import { readFileSync, readdirSync } from "#fs";
import { deleteActivity, findActivity, logActivity, recordActivity, updateActivity } from "./activities";
import { allowed, configure } from "./configure";
import { ActivityKind, CrmActivitiesAction, localStamp, stampDay, stampTime } from "./models";
import { listOutcomes, moveOutcome, recordOutcome, removeOutcome, restoreOutcome, saveOutcome } from "./outcomes";
import activitiesLoad from "./pages/activities";
import outcomesLoad from "./pages/outcomes";
import { loadTimeline, timelineDetails } from "./timeline";
import { ADA, BEN, NO_ID, RESPONSE, allowOnly, note, record, request, setUp } from "./test-data";

const ACTIONS = [
  CrmActivitiesAction.Read,
  CrmActivitiesAction.ReadAll,
  CrmActivitiesAction.Log,
  CrmActivitiesAction.Change,
  CrmActivitiesAction.ManageOutcomes,
];

type Calls = Record<string, () => unknown>;

/* The rows the guarded functions act on, and an open timeline. They are
   made with every action allowed, before the hook under test is set, so
   they exist whatever that hook refuses. */
function rows() {
  setUp();

  const company = record();
  const first = note(company, { subject: "First" });
  const second = note(company, { subject: "Second", occurredAt: new Date(Date.now() - 7200000) });
  const third = note(company, { subject: "Third", occurredAt: new Date(Date.now() - 9000000) });
  const view = loadTimeline(company).entries;
  const spare = recordOutcome({ kind: ActivityKind.Call, name: `Spare ${uuidv7()}` });

  return { company, first, second, third, view, spare };
}

type Rows = ReturnType<typeof rows>;

/* How many rows each table holds and when a row was last changed, so a
   refused write that still wrote is seen. */
function counts(): unknown {
  return db.query`
    select
      (select count(*) from crmActivities.activities)::int as activities,
      (select count(*) from crmActivities.activitySubjects)::int as subjects,
      (select count(*) from crmActivities.outcomes)::int as outcomes,
      (select max(updatedAt) from crmActivities.activities) as activityChangedAt,
      (select max(updatedAt) from crmActivities.outcomes) as outcomeChangedAt
  `.firstOrThrow();
}

function typedEntry() {
  const now = localStamp(new Date());

  return {
    id: uuidv7(),
    kind: ActivityKind.Note,
    occurredOn: stampDay(now),
    occurredTime: stampTime(now),
    subject: "Typed",
    subjects: [],
  };
}

/* Every function a browser can reach, under the action it passes to the
   authorize hook. */
function guarded(made: Rows): Record<CrmActivitiesAction, Calls> {
  const [newest, middle, oldest] = made.view.toArray();

  return {
    [CrmActivitiesAction.Read]: {
      loadTimeline: () => loadTimeline(made.company),
      timelineDetails: () => timelineDetails(made.company, [newest.id]),
    },

    [CrmActivitiesAction.ReadAll]: {
      "activities load": () => activitiesLoad(request(), RESPONSE),
    },

    [CrmActivitiesAction.Log]: {
      logActivity: () => logActivity({ kind: ActivityKind.Note, subject: "Logged", subjects: [made.company] }),
      "a timeline's insert": () => made.view.insert(typedEntry()),
    },

    [CrmActivitiesAction.Change]: {
      updateActivity: () => updateActivity(made.first.id, { subject: "Changed" }),
      deleteActivity: () => deleteActivity(made.first.id),
      "a timeline's update": () => made.view.update({ ...middle, subject: "Changed" }),
      "a timeline's delete": () => made.view.delete(oldest),
    },

    [CrmActivitiesAction.ManageOutcomes]: {
      "outcomes load": () => outcomesLoad(request(), RESPONSE),
      saveOutcome: () => saveOutcome({ kind: ActivityKind.Call, name: `Added ${uuidv7()}` }),
      moveOutcome: () => moveOutcome(made.spare.id, -1),
      removeOutcome: () => removeOutcome(made.spare.id),
      restoreOutcome: () => restoreOutcome(made.spare.id),
    },
  };
}

/* One call of each action that returns when the hook allows it. */
function allowedCalls(made: Rows): Record<CrmActivitiesAction, () => unknown> {
  return {
    [CrmActivitiesAction.Read]: () => loadTimeline(made.company),
    [CrmActivitiesAction.ReadAll]: () => activitiesLoad(request(), RESPONSE),
    [CrmActivitiesAction.Log]: () => made.view.insert(typedEntry()),
    [CrmActivitiesAction.Change]: () => updateActivity(made.second.id, { subject: "Allowed" }),
    [CrmActivitiesAction.ManageOutcomes]: () => moveOutcome(made.spare.id, -1),
  };
}

/* Checks that a hook which refuses one action refuses every function of
   that action, and no function of another action. The calls are held as
   values, so they are awaited here by hand. */
async function refusesOnly(refused: CrmActivitiesAction): Promise<void> {
  const made = rows();

  allowOnly(ACTIONS.filter((action) => action !== refused));

  for (const [name, call] of Object.entries(guarded(made)[refused])) {
    const err = throws(call);

    assert(err instanceof ForbiddenError, `${name} threw ${err}`);
    equal(err.message, `refused ${CrmActivitiesAction[refused]}`);
  }

  const calls = allowedCalls(made);

  for (const action of ACTIONS) {
    if (action !== refused) {
      await calls[action]();
    }
  }
}

/* Checks that every function of every action refuses, and writes nothing. */
function allRefuse(made: Rows, kind: typeof ForbiddenError | typeof AuthError = ForbiddenError): void {
  const before = counts();

  for (const action of ACTIONS) {
    for (const [name, call] of Object.entries(guarded(made)[action])) {
      const err = throws(call);

      assert(err instanceof kind, `${name} threw ${err}`);
    }
  }

  equal(counts(), before);
}

/* The names of the `@rpc` functions in the package's source and of its page
   folders, read from the files, so a function added later and left out of
   guarded() fails the test that compares the two. */
function browserReachable(): string[] {
  const src = `${process.cwd()}/src`;
  const names: string[] = [];

  for (const file of readdirSync(src)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) {
      continue;
    }

    const text = readFileSync(`${src}/${file}`, "utf8");

    for (const found of text.matchAll(/@rpc\b[^/]*\*\/\s*export (?:async )?function (\w+)/g)) {
      names.push(found[1]);
    }
  }

  for (const folder of readdirSync(`${src}/pages`)) {
    names.push(`${folder} load`);
  }

  return names.sort();
}

test("authorize", () => {
  test("guarded() names every @rpc function, every page and every write of the live timeline", () => {
    const named = Object.values(guarded(rows())).flatMap((calls) => Object.keys(calls)).sort();

    equal(named, [
      ...browserReachable(),
      "a timeline's delete",
      "a timeline's insert",
      "a timeline's update",
      "loadTimeline",
    ].sort());
  });

  test("signed out, every function refuses before the hook is asked and writes nothing", () => {
    const made = rows();
    const before = counts();
    let asked = 0;

    configure({
      currentUserId: () => null,

      authorize: () => {
        asked += 1;

        return true;
      },
    });

    // Nobody is refused with the error of a missing sign-in, a 401.
    allRefuse(made, AuthError);
    assert(throws(() => allowed(CrmActivitiesAction.Read)) instanceof AuthError);

    // An id no activity has is refused like one an activity has.
    assert(throws(() => updateActivity(uuidv7(), { subject: "x" })) instanceof AuthError, "updateActivity of no activity");
    assert(throws(() => deleteActivity(uuidv7())) instanceof AuthError, "deleteActivity of no activity");
    assert(throws(() => made.view.update({ ...made.view.toArray()[0], id: uuidv7() })) instanceof AuthError, "a row no timeline has");
    equal(asked, 0, "the hook is not asked about nobody");
    equal(counts(), before);

    const answers: unknown[] = [undefined, "", 0, false];

    for (const answer of answers) {
      configure({ currentUserId: (() => answer) as never, authorize: () => true });
      assert(throws(() => loadTimeline(made.company)) instanceof AuthError, `${String(answer)} is nobody`);
    }

    configure({ authorize: () => true });
    allRefuse(made, AuthError);
  });

  test("a hook that refuses Read refuses the timeline and its details and nothing else", async () => {
    await refusesOnly(CrmActivitiesAction.Read);
  });

  test("a hook that refuses ReadAll refuses the activities page and nothing else", async () => {
    await refusesOnly(CrmActivitiesAction.ReadAll);
  });

  test("a hook that refuses Log refuses logActivity and a timeline's insert and nothing else", async () => {
    await refusesOnly(CrmActivitiesAction.Log);
  });

  test("a hook that refuses Change refuses every update and delete and nothing else", async () => {
    await refusesOnly(CrmActivitiesAction.Change);
  });

  test("a hook that refuses ManageOutcomes refuses the outcomes page and its writes and nothing else", async () => {
    await refusesOnly(CrmActivitiesAction.ManageOutcomes);
  });

  test("with no hook, every function of every action refuses, and nothing is written", () => {
    const made = rows();

    configure({ currentUserId: () => ADA.id });

    allRefuse(made);
  });

  test("a hook that returns nothing is refused by every function of every action", () => {
    const made = rows();

    // An app whose hook checks and forgets to answer.
    configure({
      currentUserId: () => ADA.id,
      authorize: (() => {}) as unknown as () => boolean,
    });

    allRefuse(made);
  });

  test("an async hook that returns false is refused, and one that returns true is allowed", async () => {
    const made = rows();

    configure({ currentUserId: async () => ADA.id, authorize: async () => false });

    allRefuse(made);
    equal(allowed(CrmActivitiesAction.Read), false);

    configure({ currentUserId: async () => ADA.id, authorize: async () => true });

    const calls = allowedCalls(made);

    for (const action of ACTIONS) {
      await calls[action]();
    }

    equal(allowed(CrmActivitiesAction.Read), true);
  });

  test("an async hook that refuses after reading the database stops the call before it reads or writes", () => {
    const made = rows();

    for (const refused of ACTIONS) {
      configure({
        currentUserId: async () => ADA.id,
        authorize: async (action) => {
          const read = db.query`select 1 from crmActivities.outcomes`.length;

          if (action === refused || read === 0) {
            throw new ForbiddenError(`refused ${CrmActivitiesAction[action]}`);
          }

          return true;
        },
      });

      const before = counts();

      for (const [name, call] of Object.entries(guarded(made)[refused])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
        equal(err.message, `refused ${CrmActivitiesAction[refused]}`);
      }

      equal(counts(), before);
    }
  });

  test("the hook is given the record for Read and Log, and the people of the activity for Change", () => {
    const made = rows();
    const told: string[] = [];

    configure({
      currentUserId: () => ADA.id,
      authorize: (action, about) => {
        told.push(
          [CrmActivitiesAction[action], about.subject?.kind, about.activity?.loggedByUserId]
            .filter((part) => part !== undefined)
            .join(" "),
        );

        return true;
      },
    });

    loadTimeline(made.company);
    logActivity({ kind: ActivityKind.Note, subject: "Logged", subjects: [made.company, record("deal")] });
    updateActivity(made.first.id, { subject: "Changed" });
    outcomesLoad(request(), RESPONSE);

    assert(told.includes("Read company"), told.join(", "));
    assert(told.includes("Log company"), told.join(", "));
    assert(told.includes("Log deal"), told.join(", "));
    assert(told.includes(`Change ${ADA.id}`), told.join(", "));
    assert(told.includes("ManageOutcomes"), told.join(", "));
  });

  test("a person logs what they did, and what another person did only with Change for that person's own entries", () => {
    const made = rows();
    let me = BEN.id;

    // The hook of an app: Ada, the manager, changes every entry, and anyone
    // else the entries they logged or did.
    configure({
      currentUserId: () => me,
      users: () => [ADA, BEN],
      authorize: (action, about) => {
        if (action !== CrmActivitiesAction.Change || me === ADA.id) {
          return true;
        }

        return about.activity?.loggedByUserId === me || about.activity?.doneByUserId === me;
      },
    });

    const typed = { kind: ActivityKind.Note, subject: "Called", subjects: [made.company] };
    const mine = logActivity(typed);

    equal([mine.loggedByUserId, mine.doneByUserId], [BEN.id, BEN.id]);
    equal(logActivity({ ...typed, doneByUserId: BEN.id }).doneByUserId, BEN.id);

    const row = loadTimeline(made.company).entries.toArray().find((each) => each.activityId === mine.id);
    const before = counts();

    const calls: Calls = {
      "logActivity for Ada": () => logActivity({ ...typed, doneByUserId: ADA.id }),
      "a timeline's insert for Ada": () => made.view.insert({ ...typedEntry(), doneByUserId: ADA.id }),
      "updateActivity that names Ada": () => updateActivity(mine.id, { doneByUserId: ADA.id }),
      "a timeline's update that names Ada": () => made.view.update({ ...row!, doneByUserId: ADA.id }),
    };

    for (const [name, call] of Object.entries(calls)) {
      const err = throws(call);

      assert(err instanceof ForbiddenError, `${name} threw ${err}`);
    }

    equal(counts(), before, "nothing was written");
    equal(findActivity(mine.id).doneByUserId, BEN.id);
    equal(loadTimeline(made.company).doers, [BEN], "the choice offers the rep alone");

    me = ADA.id;
    assert(throws(() => logActivity({ ...typed, doneByUserId: uuidv7() })) instanceof ForbiddenError, "a person the app does not offer");
    equal(logActivity({ ...typed, doneByUserId: BEN.id }).doneByUserId, BEN.id, "a manager logs for a rep");
    equal(updateActivity(mine.id, { doneByUserId: ADA.id }).doneByUserId, ADA.id);
    equal(loadTimeline(made.company).doers, [ADA, BEN]);

    // An entry keeps the person it names when another person edits it.
    me = BEN.id;

    const adas = logActivity(typed);

    equal(updateActivity(adas.id, { subject: "Renamed" }).doneByUserId, BEN.id);
    equal(updateActivity(mine.id, { subject: "Renamed", doneByUserId: ADA.id }).doneByUserId, ADA.id, "the stored person is kept");
  });

  test("a refused person gets one answer for an id that names a row and an id that names none", () => {
    const made = rows();
    const elsewhere = record();

    note(elsewhere, { subject: "On another record" });

    const [newest, middle] = made.view.toArray();
    const [other] = loadTimeline(elsewhere).entries.toArray();

    /* Every function a browser reaches that takes the id of a row, as Ben
       calls it: the id of a stored row he is refused, the call, and whether
       a person the hook allows is told an unknown id is one. Ada logged
       every row, and Ben changes only what he logged himself. */
    const named: { name: string; stored: string; unknown: boolean; call: (id: string) => unknown }[] = [
      { name: "updateActivity", stored: made.first.id, unknown: true, call: (id) => updateActivity(id, { subject: "Taken" }) },
      { name: "deleteActivity", stored: made.first.id, unknown: true, call: (id) => deleteActivity(id) },
      {
        name: "a timeline's update",
        stored: newest.id,
        unknown: true,
        call: (id) => made.view.update({ ...newest, id, subject: "Taken" }),
      },
      { name: "a timeline's delete", stored: middle.id, unknown: true, call: (id) => made.view.delete({ ...middle, id }) },
      {
        name: "a timeline's update of a row of another record's timeline",
        stored: other.id,
        unknown: true,
        call: (id) => made.view.update({ ...newest, id, subject: "Taken" }),
      },
      {
        name: "a timeline's delete of a row of another record's timeline",
        stored: other.id,
        unknown: true,
        call: (id) => made.view.delete({ ...middle, id }),
      },
      { name: "timelineDetails", stored: newest.id, unknown: false, call: (id) => timelineDetails(made.company, [id]) },
      {
        name: "saveOutcome",
        stored: made.spare.id,
        unknown: true,
        call: (id) => saveOutcome({ id, kind: ActivityKind.Call, name: `Taken ${uuidv7()}` }),
      },
      { name: "moveOutcome", stored: made.spare.id, unknown: true, call: (id) => moveOutcome(id, -1) },
      { name: "removeOutcome", stored: made.spare.id, unknown: true, call: (id) => removeOutcome(id) },
      { name: "restoreOutcome", stored: made.spare.id, unknown: true, call: (id) => restoreOutcome(id) },
    ];

    // The table names every @rpc function and page that takes a row's id,
    // so one added later and left out fails here.
    const reached = new Set(["activities load", "logActivity", "outcomes load"]);

    for (const each of named) {
      if (!each.name.startsWith("a timeline's")) {
        reached.add(each.name);
      }
    }

    equal([...reached].sort(), browserReachable());

    setUp({
      currentUserId: () => BEN.id,

      authorize: (action, about) => {
        if (action === CrmActivitiesAction.Change) {
          return about.activity?.loggedByUserId === BEN.id;
        }

        return action === CrmActivitiesAction.Log || action === CrmActivitiesAction.ReadAll;
      },
    });

    /* What an answer tells a caller: the error's class, status and text. */
    const answer = (call: () => unknown): unknown[] => {
      const err = throws(call) as (Error & { status?: number }) | null;

      return [err?.constructor.name, err?.status, err?.message];
    };

    const before = counts();

    for (const each of named) {
      const stored = answer(() => each.call(each.stored));

      equal(stored[0], "ForbiddenError", `${each.name}, an id that names a row`);
      equal(answer(() => each.call(NO_ID)), stored, `${each.name}, an id that names no row`);
    }

    equal(counts(), before, "nothing was written");

    // A person the hook allows is told the id names no row.
    setUp();

    for (const each of named.filter((one) => one.unknown)) {
      const err = throws(() => each.call(NO_ID));

      assert(err instanceof NotFoundError, `${each.name} threw ${err}`);
    }

    // A row of another record's timeline is the answer of no row.
    assert(throws(() => made.view.update({ ...newest, id: other.id, subject: "Taken" })) instanceof NotFoundError);
    assert(throws(() => made.view.delete({ ...middle, id: other.id })) instanceof NotFoundError);
    equal(counts(), before, "nothing was written");
  });

  test("the functions an app calls from its own code ask no hook", () => {
    configure();

    const company = record();

    const written = recordActivity({
      kind: ActivityKind.Note,
      loggedByUserId: ADA.id,
      subject: "From a job",
      subjects: [company],
    });

    equal(written.loggedByUserId, ADA.id);
    assert(listOutcomes().length > 0, "the outcomes are read");
  });
});
