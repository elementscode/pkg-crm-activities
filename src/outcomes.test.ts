import { NotFoundError, ValidationError, test, assert, equal, throws } from "@elements/app";
import { changeActivity, findActivity, recordActivity } from "./activities";
import { ActivityKind, OutcomeWithUse } from "./models";
import {
  listOutcomes,
  moveOutcome,
  offeredOutcomes,
  recordOutcome,
  removeOutcome,
  restoreOutcome,
  saveOutcome,
} from "./outcomes";
import { ADA, NO_ID, record, setUp } from "./test-data";

function names(outcomes: OutcomeWithUse[], kind: ActivityKind): string[] {
  // The concurrency tests commit outcomes named "Race ..." while this file
  // runs, and they are no part of what is checked here.
  return outcomes
    .filter((each) => each.kind === kind && each.archivedAt === null && !each.name.startsWith("Race "))
    .map((each) => each.name);
}

function named(outcomes: OutcomeWithUse[], kind: ActivityKind, name: string): OutcomeWithUse {
  const found = outcomes.find((each) => each.kind === kind && each.name === name);

  assert(found !== undefined, `the ${kind} outcome ${name} exists`);

  return found!;
}

function invalid(call: () => unknown, words: string): void {
  const err = throws(call);

  assert(err instanceof ValidationError, `threw ${err}`);
  assert(err.message.includes(words), `"${err.message}" has "${words}"`);
}

test("outcomes", () => {
  test("a new outcome goes to the end of the list of its kind", () => {
    setUp();

    const before = names(listOutcomes(), ActivityKind.Call);
    const after = saveOutcome({ kind: ActivityKind.Call, name: "  Asked to call back " });

    equal(names(after, ActivityKind.Call), [...before, "Asked to call back"]);
    equal(named(after, ActivityKind.Call, "Asked to call back").activityCount, 0);
  });

  test("a name the kind has is refused whatever its capitals, and the same name is fine for the other kind", () => {
    setUp();

    invalid(() => saveOutcome({ kind: ActivityKind.Call, name: "connected" }), "already a call outcome named Connected");
    invalid(() => saveOutcome({ kind: ActivityKind.Call, name: "   " }), "The name of an outcome is required");
    invalid(() => saveOutcome({ kind: ActivityKind.Note, name: "Filed" }), "Only a call or a meeting");

    const after = saveOutcome({ kind: ActivityKind.Meeting, name: "Connected" });

    assert(names(after, ActivityKind.Meeting).includes("Connected"), "a meeting takes the name");
  });

  test("an outcome is renamed by its id and keeps its kind and place", () => {
    setUp();

    const held = named(listOutcomes(), ActivityKind.Meeting, "Held");
    const after = saveOutcome({ id: held.id, kind: ActivityKind.Call, name: "Took place" });
    const renamed = after.find((each) => each.id === held.id)!;

    equal(renamed.name, "Took place");
    equal(renamed.kind, ActivityKind.Meeting);
    equal(renamed.position, held.position);

    invalid(() => saveOutcome({ id: held.id, kind: ActivityKind.Meeting, name: "No show" }), "already a meeting outcome");
    assert(throws(() => saveOutcome({ id: NO_ID, kind: ActivityKind.Call, name: "x" })) instanceof NotFoundError, "unknown id");
  });

  test("an outcome moves one place up or down, and the ends of the list stay", () => {
    setUp();

    const start = names(listOutcomes(), ActivityKind.Call);
    const second = named(listOutcomes(), ActivityKind.Call, start[1]);
    const up = moveOutcome(second.id, -1);

    equal(names(up, ActivityKind.Call), [start[1], start[0], ...start.slice(2)]);
    equal(names(moveOutcome(second.id, -1), ActivityKind.Call), names(up, ActivityKind.Call));
    equal(names(moveOutcome(second.id, 1), ActivityKind.Call), start);

    const last = named(listOutcomes(), ActivityKind.Call, start[start.length - 1]);

    equal(names(moveOutcome(last.id, 1), ActivityKind.Call), start);
    equal(names(listOutcomes(), ActivityKind.Meeting), ["Held", "Rescheduled", "No show"]);
    invalid(() => moveOutcome(last.id, 2 as 1), "one place up or one place down");
  });

  test("removing an outcome no activity has deletes it", () => {
    setUp();

    const added = named(saveOutcome({ kind: ActivityKind.Call, name: "Busy" }), ActivityKind.Call, "Busy");
    const after = removeOutcome(added.id);

    equal(after.some((each) => each.id === added.id), false);
    assert(throws(() => removeOutcome(added.id)) instanceof NotFoundError, "it is gone");
  });

  test("removing an outcome activities have keeps it for them, stops offering it, and restore offers it again", () => {
    setUp();

    const connected = named(listOutcomes(), ActivityKind.Call, "Connected");

    const call = recordActivity({
      kind: ActivityKind.Call,
      loggedByUserId: ADA.id,
      subject: "Call",
      outcomeId: connected.id,
      subjects: [record()],
    });

    const after = removeOutcome(connected.id);
    const kept = after.find((each) => each.id === connected.id)!;

    assert(kept.archivedAt !== null, "it is kept and marked");
    assert(kept.activityCount >= 1, "it counts its activity");
    equal(offeredOutcomes().some((each) => each.id === connected.id), false);
    equal(findActivity(call.id).outcomeId, connected.id);

    // An entry that has it can still be saved with it.
    equal(changeActivity(call.id, { subject: "Call again" }).outcomeId, connected.id);

    // It does not move while it is not offered.
    equal(moveOutcome(connected.id, 1).find((each) => each.id === connected.id)!.position, connected.position);

    const restored = restoreOutcome(connected.id);

    equal(restored.find((each) => each.id === connected.id)!.archivedAt, null);
    equal(names(restored, ActivityKind.Call)[0], "Connected");
  });

  test("recordOutcome writes with no access check, for a seed", () => {
    setUp({ authorize: () => false });

    const added = recordOutcome({ kind: ActivityKind.Meeting, name: "Cancelled by them" });

    equal(added.kind, ActivityKind.Meeting);
    equal(added.archivedAt, null);
  });

  test("both lists of outcomes have the kinds in the order of ActivityKind", () => {
    setUp();

    const order = Object.values(ActivityKind);

    for (const list of [listOutcomes(), offeredOutcomes()]) {
      const places = list.map((each) => order.indexOf(each.kind));
      const kinds = list.map((each) => each.kind).filter((kind, at, all) => all.indexOf(kind) === at);

      equal(places, [...places].sort((a, b) => a - b), "no kind comes before a kind ActivityKind has earlier");
      equal(kinds, [ActivityKind.Call, ActivityKind.Meeting]);
    }
  });
});
