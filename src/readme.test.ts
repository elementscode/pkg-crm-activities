import { AuthError, ForbiddenError, test, assert, equal, throws } from "@elements/app";
import { deleteActivity, logActivity, updateActivity } from "./activities";
import { CrmActivitiesHooks, configure } from "./configure";
import { ActivityKind, CrmActivitiesAction, CrmActivitiesRequest } from "./models";
import activitiesLoad from "./pages/activities";
import outcomesLoad from "./pages/outcomes";
import { loadTimeline } from "./timeline";
import { ADA, BEN, RESPONSE, note, record, request } from "./test-data";

/* Who is signed in, with the roles the app's users table gives them. */
let me: { id: string; roles: string[] } | undefined;

/* The two functions of `@elements/auth` the README's hooks call, with the
   same signatures, over the user of this file. The package does not depend
   on `@elements/auth`, so the tests stand in for it. */
const auth = {
  currentUser: () => me,

  requireRoles: (roles: string[]) => {
    if (me === undefined) {
      throw new AuthError();
    }

    if (!roles.every((role) => me!.roles.includes(role))) {
      throw new ForbiddenError();
    }

    return me;
  },
};

/* The hooks of the README's Setup, as the README prints them, so the build
   type checks them and the tests run them. */
const SETUP: CrmActivitiesHooks = {
  authorize: (action) => {
    switch (action) {
      case CrmActivitiesAction.Read:
      case CrmActivitiesAction.ReadAll:
      case CrmActivitiesAction.Log:
      case CrmActivitiesAction.Change:
        auth.requireRoles(["staff"]);

        return true;

      case CrmActivitiesAction.ManageOutcomes:
        auth.requireRoles(["owner"]);

        return true;

      default:
        return false;
    }
  },
  currentUserId: () => auth.currentUser()?.id ?? null,
};

/* The authorize of the README's Hooks section, as the README prints it. */
function authorize(action: CrmActivitiesAction, about: CrmActivitiesRequest): boolean {
  const user = auth.requireRoles(["staff"]);
  const manager = user.roles.includes("manager");

  switch (action) {
    case CrmActivitiesAction.Read:
    case CrmActivitiesAction.Log:
      return true;

    case CrmActivitiesAction.Change:
      return manager || about.activity?.loggedByUserId === user.id;

    case CrmActivitiesAction.ReadAll:
    case CrmActivitiesAction.ManageOutcomes:
      return manager;

    default:
      return false;
  }
}

/* The calls a visitor and a user with no role are refused. */
function refusedCalls(company: { kind: string; id: string }, activityId: string): Record<string, () => unknown> {
  return {
    loadTimeline: () => loadTimeline(company),
    activities: () => activitiesLoad(request(), RESPONSE),
    outcomes: () => outcomesLoad(request(), RESPONSE),
    logActivity: () => logActivity({ kind: ActivityKind.Note, subject: "x", subjects: [company] }),
    updateActivity: () => updateActivity(activityId, { subject: "Taken" }),
    deleteActivity: () => deleteActivity(activityId),
  };
}

test("readme", () => {
  test("the setup's hook refuses a visitor and a user with no role, and gives staff the timeline and an owner the outcomes", () => {
    const company = record();
    const logged = note(company);

    configure(SETUP);

    me = { id: BEN.id, roles: ["staff"] };
    equal(loadTimeline(company).entries.toArray().length, 1);
    equal(activitiesLoad(request(), RESPONSE).title, "Activities");
    assert(throws(() => outcomesLoad(request(), RESPONSE)) instanceof ForbiddenError, "staff do not manage outcomes");

    me = { id: ADA.id, roles: ["staff", "owner"] };
    assert(outcomesLoad(request(), RESPONSE) !== undefined);

    for (const visitor of [undefined, { id: BEN.id, roles: [] }]) {
      me = visitor;

      for (const [name, call] of Object.entries(refusedCalls(company, logged.id))) {
        // A visitor is refused with a 401 and a user with no role with a 403.
        assert(throws(call) instanceof (visitor ? ForbiddenError : AuthError), `${name} for ${visitor ? "a user with no role" : "a visitor"}`);
      }
    }
  });

  test("the hook by person refuses a visitor everything, and gives a rep their own entries and a manager every entry", () => {
    const company = record();
    const adas = note(company);

    configure({ authorize, currentUserId: () => auth.currentUser()?.id ?? null });

    me = { id: BEN.id, roles: ["staff"] };

    const bens = logActivity({ kind: ActivityKind.Note, subject: "Mine", subjects: [company] });

    equal(updateActivity(bens.id, { subject: "Still mine" }).subject, "Still mine");
    assert(throws(() => updateActivity(adas.id, { subject: "Taken" })) instanceof ForbiddenError, "a rep and another's entry");
    assert(throws(() => activitiesLoad(request(), RESPONSE)) instanceof ForbiddenError, "a rep and the team's page");

    me = { id: ADA.id, roles: ["staff", "manager"] };
    equal(updateActivity(bens.id, { subject: "Managed" }).subject, "Managed");

    for (const visitor of [undefined, { id: BEN.id, roles: [] }]) {
      me = visitor;

      for (const [name, call] of Object.entries(refusedCalls(company, bens.id))) {
        // A visitor is refused with a 401 and a user with no role with a 403.
        assert(throws(call) instanceof (visitor ? ForbiddenError : AuthError), `${name} for ${visitor ? "a user with no role" : "a visitor"}`);
      }
    }
  });
});
