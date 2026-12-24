import { ForbiddenError, Request, Response, uuidv7 } from "@elements/app";
import { recordActivity } from "./activities";
import { CrmActivitiesHooks, configure } from "./configure";
import {
  Activity,
  ActivityKind,
  CrmActivitiesAction,
  CrmActivitiesRequest,
  NewActivity,
  SubjectLabel,
  SubjectRef,
  UserOption,
} from "./models";

/* Invented people for the tests. The ids are fixed so a test can name them. */
export const ADA: UserOption = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Ada Park" };

export const BEN: UserOption = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Ben Ortiz" };

export const NO_ID = "00000000-0000-4000-8000-000000000000";

/* A response nothing reads. */
export const RESPONSE = {} as unknown as Response;

/** A request with route params and a query, as a load function reads it. */
export function request(params: Record<string, string> = {}, query: Record<string, string> = {}): Request {
  return { params, query } as unknown as Request;
}

/** A record no other test has: a company, a person or a deal with a new id. */
export function record(kind: string = "company"): SubjectRef {
  return { kind, id: uuidv7() };
}

/** The name the tests' subjects hook gives a record. */
export function nameOf(subject: SubjectRef): string {
  return `${subject.kind} ${subject.id.slice(-4)}`;
}

function labels(subjects: SubjectRef[]): SubjectLabel[] {
  return subjects.map((subject) => ({ ...subject, name: nameOf(subject) }));
}

/**
 * Configures the package as an app would: every action allowed, two
 * people, a name for every record, and Ada signed in. `fns` replaces hooks.
 */
export function setUp(fns: CrmActivitiesHooks = {}): void {
  configure({
    authorize: () => true,
    currentUserId: () => ADA.id,
    users: () => [ADA, BEN],
    subjects: labels,
    ...fns,
  });
}

/** Configures the package with a hook that allows only the actions named. */
export function allowOnly(actions: CrmActivitiesAction[], fns: CrmActivitiesHooks = {}): void {
  setUp({
    authorize: (action: CrmActivitiesAction, about: CrmActivitiesRequest) => {
      if (!actions.includes(action)) {
        throw new ForbiddenError(`refused ${CrmActivitiesAction[action]}`);
      }

      return true;
    },
    ...fns,
  });
}

/** A note Ada logged about a record, an hour ago unless a time is given. */
export function note(subject: SubjectRef, fields: Partial<NewActivity> = {}): Activity {
  return recordActivity({
    kind: ActivityKind.Note,
    occurredAt: new Date(Date.now() - 3600000),
    loggedByUserId: ADA.id,
    subject: "Asked about pricing",
    subjects: [subject],
    ...fields,
  });
}
