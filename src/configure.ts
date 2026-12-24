import { AuthError, ForbiddenError } from "@elements/app";
import {
  CrmActivitiesAction,
  CrmActivitiesRequest,
  FollowUpRequest,
  SubjectLabel,
  SubjectRef,
  UserOption,
} from "./models";

/** How many activities a timeline loads at first, and with each "Show earlier". */
export const TIMELINE_PAGE_SIZE = 25;

/** How many activities one page of the activities page lists. */
export const ACTIVITIES_PAGE_SIZE = 50;

/**
 * Functions the app passes to the package. A plain verb or noun is a
 * function the app supplies. Each may return a promise, as a function that
 * reads the app's database does, and the package waits for every one.
 */
export interface CrmActivitiesHooks {
  /**
   * Decides whether the signed-in user may take an action. It returns
   * true to allow it. Any other answer refuses: false, nothing, or no
   * `authorize` passed. It may also throw to refuse, and that error is
   * thrown on unchanged. Every page's load function, every `@rpc` function
   * and every handler of the live timeline calls it first. With nobody
   * signed in, which is a `currentUserId` that answers null or is not
   * passed, the package refuses with an AuthError and does not call
   * it. about names the record
   * whose timeline is read or written, and for Change the people of the
   * activity, so a hook can allow a rep their own entries and a manager
   * anyone's.
   */
  authorize?: (action: CrmActivitiesAction, about: CrmActivitiesRequest) => boolean | Promise<boolean>;

  /**
   * The id of the current user: who is logging an activity. Null, or no
   * hook, is nobody, and the package refuses every request of nobody.
   */
  currentUserId?: () => string | null | Promise<string | null>;

  /** The people who log and do activities, for their names and for the choice of who did one. */
  users?: () => UserOption[] | Promise<UserOption[]>;

  /**
   * The name of each record in a list, for the links a page shows. It is
   * called once for a page with every record that page mentions. A record
   * the answer leaves out is shown as its kind. With no hook every record
   * is.
   */
  subjects?: (subjects: SubjectRef[]) => SubjectLabel[] | Promise<SubjectLabel[]>;

  /**
   * Creates the next step a person added while logging an activity, in the
   * app's own tasks. The package calls it inside the `db.tx()` that writes
   * the activity, so a throw undoes the activity too. With no hook the log
   * form has no next step fields.
   */
  createFollowUp?: (followUp: FollowUpRequest) => unknown;
}

let hooks: CrmActivitiesHooks = {};

/**
 * Sets the package's hooks. The package has no options: it reads no key of
 * config.jsoc and holds no path, and the app's index.ts decides where each
 * page is. Call it in the app's setup/packages.ts, which the web server,
 * the job worker and tests all run.
 *
 * @server
 */
export function configure(fns?: CrmActivitiesHooks): void {
  hooks = { ...fns };
}

/**
 * Throws unless the app's `authorize` hook returns true for the action.
 * The package decides: no hook, nobody signed in, false, nothing or any
 * other answer is a ForbiddenError. An error the hook throws is thrown on
 * unchanged.
 *
 * The build awaits the call, because the hook may read the app's database.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: CrmActivitiesAction, about: CrmActivitiesRequest = {}): void {
  throw new Error("@elements/crm-activities: authorize() is called through authorizeAsync().");
}

/** @server */
export async function authorizeAsync(
  action: CrmActivitiesAction,
  about: CrmActivitiesRequest = {},
): Promise<void> {
  // Nobody is signed in. The package has no public action, so it refuses
  // here, with the error of a missing sign-in, and the hook is never asked
  // to decide for nobody.
  await requireUserAsync();

  if (!hooks.authorize) {
    throw new ForbiddenError();
  }

  if ((await hooks.authorize(action, about)) !== true) {
    throw new ForbiddenError();
  }
}

/**
 * Whether the app's `authorize` hook returns true for the action. A page
 * asks it to decide what to show, such as the log form and the Edit button
 * of an entry, after its own action was authorized. Only true is yes.
 *
 * A hook that throws a ForbiddenError also answers no, and any other error
 * it throws is thrown on unchanged.
 *
 * @server
 * @redirect to=allowedAsync
 */
export function allowed(action: CrmActivitiesAction, about: CrmActivitiesRequest = {}): boolean {
  throw new Error("@elements/crm-activities: allowed() is called through allowedAsync().");
}

/** @server */
export async function allowedAsync(
  action: CrmActivitiesAction,
  about: CrmActivitiesRequest = {},
): Promise<boolean> {
  try {
    await authorizeAsync(action, about);

    return true;
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return false;
    }

    throw err;
  }
}

/**
 * The id of the current user from the app's hook, or null with no hook.
 *
 * @server
 * @redirect to=currentUserAsync
 */
export function currentUser(): string | null {
  throw new Error("@elements/crm-activities: currentUser() is called through currentUserAsync().");
}

/** @server */
export async function currentUserAsync(): Promise<string | null> {
  const userId = hooks.currentUserId ? await hooks.currentUserId() : null;

  return typeof userId === "string" && userId !== "" ? userId : null;
}

/**
 * The id of the current user, or an AuthError when nobody is signed in. A
 * function a browser reaches calls it before it reads an activity by an id
 * the browser sent, so nobody learns whether an id names an activity.
 *
 * @server
 * @redirect to=requireUserAsync
 */
export function requireUser(): string {
  throw new Error("@elements/crm-activities: requireUser() is called through requireUserAsync().");
}

/** @server */
export async function requireUserAsync(): Promise<string> {
  const userId = await currentUserAsync();

  if (userId === null) {
    throw new AuthError();
  }

  return userId;
}

/**
 * The people from the app's hook, or none with no hook.
 *
 * @server
 * @redirect to=userOptionsAsync
 */
export function userOptions(): UserOption[] {
  throw new Error("@elements/crm-activities: userOptions() is called through userOptionsAsync().");
}

/** @server */
export async function userOptionsAsync(): Promise<UserOption[]> {
  return hooks.users ? await hooks.users() : [];
}

/**
 * The names the app's hook gives the records, or none with no hook. It
 * asks nothing for an empty list.
 *
 * @server
 * @redirect to=subjectLabelsAsync
 */
export function subjectLabels(subjects: SubjectRef[]): SubjectLabel[] {
  throw new Error("@elements/crm-activities: subjectLabels() is called through subjectLabelsAsync().");
}

/** @server */
export async function subjectLabelsAsync(subjects: SubjectRef[]): Promise<SubjectLabel[]> {
  if (!hooks.subjects || subjects.length === 0) {
    return [];
  }

  return await hooks.subjects(subjects);
}

/**
 * Whether the app passed a createFollowUp hook.
 *
 * @server
 */
export function canFollowUp(): boolean {
  return hooks.createFollowUp !== undefined;
}

/**
 * Gives a next step to the app's createFollowUp hook.
 *
 * @server
 * @redirect to=createFollowUpAsync
 */
export function createFollowUp(followUp: FollowUpRequest): void {
  throw new Error("@elements/crm-activities: createFollowUp() is called through createFollowUpAsync().");
}

/** @server */
export async function createFollowUpAsync(followUp: FollowUpRequest): Promise<void> {
  if (!hooks.createFollowUp) {
    throw new Error(
      "@elements/crm-activities: createFollowUp() needs the createFollowUp hook. Check canFollowUp() first.",
    );
  }

  await hooks.createFollowUp(followUp);
}
