import type { LiveView } from "@elements/app";

/** What a person can do with the activities. The app's authorize hook is given one. */
export enum CrmActivitiesAction {
  /** Open the timeline of one record and receive its live changes. The hook is given the record. */
  Read,

  /** Open the activities page, which lists what the whole team logged. */
  ReadAll,

  /** Log an activity on a record. The hook is given the record. */
  Log,

  /** Change or delete one activity. The hook is given who logged it and who did it. */
  Change,

  /** Open the outcomes page, and add, rename, reorder and remove outcomes. */
  ManageOutcomes,
}

/**
 * What an activity is. The values are the ones the check constraints
 * activitiesKindCheck and outcomesKindCheck allow in the kind column of
 * crmActivities.activities and crmActivities.outcomes, and a test compares
 * the lists. An email is one a person sent or received and
 * logged by hand: the package sends none. A system entry is a line the
 * app's own code writes about something that happened to a record, such as
 * "Moved to Proposal by Imogen": no person logs, changes or deletes one.
 */
export enum ActivityKind {
  Call = "call",
  Meeting = "meeting",
  Note = "note",
  Email = "email",
  System = "system",
}

/** The kinds a person logs, in the order the log form offers them. */
export const ACTIVITY_KINDS: ActivityKind[] = [
  ActivityKind.Call,
  ActivityKind.Meeting,
  ActivityKind.Note,
  ActivityKind.Email,
];

/** The kinds that have a duration and an outcome. */
export const OUTCOME_KINDS: ActivityKind[] = [ActivityKind.Call, ActivityKind.Meeting];

/**
 * A record of the app an activity is about. kind is a word the app chooses,
 * such as "company", "person" or "deal": a lowercase letter, then lowercase
 * letters and digits. id is the record's id, a UUID.
 */
export interface SubjectRef {
  kind: string;
  id: string;
}

/** A record with the name a page shows for it, from the app's subjects hook. */
export interface SubjectLabel extends SubjectRef {
  name: string;
}

/** A person who logs or does activities, from the app's users hook. */
export interface UserOption {
  id: string;
  name: string;
}

/**
 * How a call or a meeting went. position is its place in the list of its
 * kind, from 1. archivedAt is when it was taken off the list a person picks
 * from, or null while it is offered.
 */
export interface Outcome {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  kind: ActivityKind;
  name: string;
  position: number;
  archivedAt: Date | null;
}

/** An outcome with how many activities have it. */
export interface OutcomeWithUse extends Outcome {
  activityCount: number;
}

/** An outcome to add, or with an id, an outcome to rename. The kind of an outcome never changes. */
export interface NewOutcome {
  id?: string;
  kind: ActivityKind;
  name: string;
}

/**
 * One thing a person did. occurredAt is when it happened. loggedByUserId is
 * who wrote the entry and doneByUserId is who made the call or held the
 * meeting. durationMinutes and outcomeId are for a call or a meeting, and
 * null when not said. subjects is every record the activity is about.
 */
export interface Activity {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  kind: ActivityKind;
  occurredAt: Date;
  loggedByUserId: string;
  doneByUserId: string;
  subject: string;
  body: string | null;
  durationMinutes: number | null;
  outcomeId: string | null;
  subjects: SubjectRef[];
}

/**
 * An activity to write. With no occurredAt it happened now. With no
 * doneByUserId the person who logged it did it. subjects names at least one
 * record.
 */
export interface NewActivity {
  /** A system entry is written by `recordActivity` alone, and loggedByUserId is then who caused it. */
  kind: ActivityKind;
  occurredAt?: Date;
  loggedByUserId: string;
  doneByUserId?: string;
  subject: string;
  body?: string | null;
  durationMinutes?: number | null;
  outcomeId?: string | null;
  subjects: SubjectRef[];
}

/** The changes to an activity. A field left out keeps its value. */
export interface ActivityChanges {
  kind?: ActivityKind;
  occurredAt?: Date;
  doneByUserId?: string;
  subject?: string;
  body?: string | null;
  durationMinutes?: number | null;
  outcomeId?: string | null;
  subjects?: SubjectRef[];
}

/**
 * A next step a person adds while logging an activity, such as "Call back
 * on Friday". The package stores none of it: it is given to the app's
 * createFollowUp hook. dueOn is a day, "2026-12-28".
 */
export interface FollowUp {
  title: string;
  dueOn: string;
}

/** What the createFollowUp hook is given: the next step, the activity it follows and who logged it. */
export interface FollowUpRequest extends FollowUp {
  activity: Activity;

  /** The person the next step is for: the one who did the activity. */
  userId: string;
}

/** Who wrote an activity and who did it, for the authorize hook to compare with the current user. */
export interface ActivityPeople {
  loggedByUserId: string;
  doneByUserId: string;
}

/**
 * What the authorize hook is told about an action. subject is the record
 * whose timeline is read or written, for Read, Log and Change. activity is
 * the people of the activity being changed or deleted, for Change.
 */
export interface CrmActivitiesRequest {
  subject?: SubjectRef;
  activity?: ActivityPeople;
}

/**
 * One activity on the timeline of one record: a row of a live view. id is
 * the id of the row that ties the activity to this record, and activityId
 * the id of the activity. occurredOn and occurredTime are the day and the
 * time of occurredAt on the app server's clock, "2026-12-24" and "14:30".
 * outcomeName is the name of the outcome, or null. subjects is every record
 * the activity is about, this one included.
 */
export interface TimelineEntry {
  id: string;
  subjectKind: string;
  subjectId: string;
  activityId: string;
  kind: ActivityKind;
  occurredAt: Date;
  occurredOn: string;
  occurredTime: string;
  loggedByUserId: string;
  doneByUserId: string;
  subject: string;
  body: string | null;
  durationMinutes: number | null;
  outcomeId: string | null;
  outcomeName: string | null;

  /**
   * The records the entry is about. A row a browser receives holds the
   * timeline's own record alone: the other records reach a page through
   * `TimelineDetails.about`, which is made for the person reading. A row a
   * browser sends names the records the person chose.
   */
  subjects: SubjectRef[];

  /** How many records the entry is about besides the timeline's own. */
  otherSubjects: number;

  /**
   * A next step sent with a new entry, for the createFollowUp hook. It is
   * never stored and never read back.
   */
  followUp?: FollowUp | null;
}

/** What a person did to a timeline. The values are the words a page's code reads. */
export enum TimelineChangeKind {
  Logged = "logged",
  Changed = "changed",
  Deleted = "deleted",
}

/**
 * What `<ActivityTimeline>` tells the page after the person using it
 * logged, changed or deleted an entry and the server saved it. entry is the
 * entry as the timeline holds it, and for a delete as it was. followUp is
 * the next step that was created with a logged entry, or null.
 */
export interface TimelineChange {
  kind: TimelineChangeKind;
  entry: TimelineEntry;
  followUp: FollowUp | null;
}

/** What `<ActivityEntry>` draws of an activity. A TimelineEntry and an ActivityRow each have it. */
export interface ActivityFacts {
  kind: ActivityKind;
  occurredTime: string;
  loggedByUserId: string;
  doneByUserId: string;
  subject: string;
  body: string | null;
  durationMinutes: number | null;
  outcomeName: string | null;
}

/** A record an entry is about, as `<ActivityEntry>` draws it: a link, or text when href is null. */
export interface AboutLink {
  id: string;
  name: string;
  href: string | null;
}

/**
 * Another record an entry is about, as the person reading is given it. id
 * is null for a record the person may not read: the page then has its kind
 * and nothing that says which record it is.
 */
export interface AboutRef {
  kind: string;
  id: string | null;
}

/**
 * What a timeline knows beyond its rows, made for the person reading:
 * names by `subjectKey`, whether the person may change an activity by
 * `peopleKey`, and by the id of a row the other records its entry is about.
 */
export interface TimelineDetails {
  names: Record<string, string>;
  changeable: Record<string, boolean>;
  about: Record<string, AboutRef[]>;
}

/**
 * What `<ActivityTimeline>` draws, from `loadTimeline`. entries is the live
 * view of the record's activities, the newest first. users is the team,
 * for names, and doers the people the "Done by" choice offers the current
 * person. now is the app server's clock when the page was made,
 * "2026-12-24T14:30".
 */
export interface TimelineData {
  subject: SubjectRef;
  entries: LiveView<TimelineEntry>;
  details: TimelineDetails;
  users: UserOption[];
  doers: UserOption[];
  outcomes: Outcome[];
  currentUserId: string | null;
  canLog: boolean;
  canFollowUp: boolean;
  now: string;
}

/** The addresses a timeline links to. The app's page passes them to the template as `links`. */
export interface ActivityTimelineLinks {
  /**
   * The app's page of one record, from its kind and id. null for a record
   * the app has no page for, and its name is then text with no link.
   */
  subject: (kind: string, id: string) => string | null;
}

/**
 * One activity as the activities page lists it, with its outcome's name,
 * the names of its records, and its day and time on the app server's clock.
 */
export interface ActivityRow extends Activity {
  occurredOn: string;
  occurredTime: string;
  outcomeName: string | null;
  labels: SubjectLabel[];
}

/**
 * What narrows a list of activities. fromOn and toOn are the first and last
 * day on the app server's clock. search keeps the activities whose subject
 * or body has every word, or a word that starts with it. With no kind the
 * list is what people logged, and the kind `system` lists the system
 * entries.
 */
export interface ActivityFilter {
  kind?: ActivityKind;
  doneByUserId?: string;
  fromOn?: string;
  toOn?: string;
  search?: string;
  subject?: SubjectRef;
}

/** One page of a list, and how many rows the list has on every page together. */
export interface Paged<T> {
  rows: T[];
  total: number;
}

/** How many activities of a kind a period has. */
export interface KindCount {
  kind: ActivityKind;
  count: number;
}

/** How many activities a person did in a period. */
export interface UserCount {
  userId: string;
  count: number;
}

/** How many activities happened on a day of a period. A day with none has a count of 0. */
export interface DayCount {
  day: string;
  count: number;
}

/** What an activity kind is called on a page. */
export function kindName(kind: ActivityKind): string {
  if (kind === ActivityKind.Call) {
    return "Call";
  }

  if (kind === ActivityKind.Meeting) {
    return "Meeting";
  }

  if (kind === ActivityKind.Note) {
    return "Note";
  }

  if (kind === ActivityKind.System) {
    return "Update";
  }

  return "Email";
}

/** The `@elements/ui` icon a kind is drawn with. */
export function kindIcon(kind: ActivityKind): "mic" | "calendar" | "file-text" | "mail" | "dot" {
  if (kind === ActivityKind.Call) {
    return "mic";
  }

  if (kind === ActivityKind.Meeting) {
    return "calendar";
  }

  if (kind === ActivityKind.Note) {
    return "file-text";
  }

  if (kind === ActivityKind.System) {
    return "dot";
  }

  return "mail";
}

/** Whether text is one of the kinds a person logs: a call, a meeting, a note or an email. */
export function isKind(text: unknown): text is ActivityKind {
  return ACTIVITY_KINDS.includes(text as ActivityKind);
}

/** Whether an activity is a system entry, which the app's code wrote and no person changes. */
export function isSystem(entry: { kind: ActivityKind }): boolean {
  return entry.kind === ActivityKind.System;
}

/** Whether a kind has a duration and an outcome: a call or a meeting. */
export function hasOutcome(kind: ActivityKind): boolean {
  return OUTCOME_KINDS.includes(kind);
}

const SUBJECT_KIND = /^[a-z][a-z0-9]{0,39}$/;

/** Whether text can be the kind of a record: a lowercase letter, then lowercase letters and digits. */
export function isSubjectKind(text: unknown): text is string {
  return typeof text === "string" && SUBJECT_KIND.test(text);
}

/** The key of a record in `TimelineDetails.names`: "deal:<id>". */
export function subjectKey(subject: SubjectRef): string {
  return `${subject.kind}:${subject.id}`;
}

/** The key of an activity's people in `TimelineDetails.changeable`. */
export function peopleKey(people: ActivityPeople): string {
  return `${people.loggedByUserId}:${people.doneByUserId}`;
}

/** Whether two refs name the same record. */
export function sameSubject(a: SubjectRef, b: SubjectRef): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** A kind of record as a word a page shows before the app names the record: "deal" is "Deal". */
export function kindWord(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

/** A person's name, or null when the app's users hook does not name them. */
export function userName(users: UserOption[], userId: string): string | null {
  const user = users.find((each) => each.id === userId);

  return user ? user.name : null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether text is a calendar day that exists, written "2026-12-21". */
export function isDay(text: unknown): text is string {
  if (typeof text !== "string" || !DAY.test(text)) {
    return false;
  }

  const date = new Date(`${text}T00:00:00Z`);

  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** The day a number of days after a day. A negative number goes back. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);

  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * An instant as the clock of the machine that runs this code shows it:
 * "2026-12-24T14:30". The package calls it on the app server only, so every
 * day and time a page shows is the server's.
 */
export function localStamp(at: Date): string {
  const day = `${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}`;

  return `${day}T${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`;
}

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Whether text is a day and a time written "2026-12-24T14:30". */
export function isStamp(text: unknown): text is string {
  return typeof text === "string"
    && STAMP.test(text)
    && isDay(text.slice(0, 10))
    && Number(text.slice(11, 13)) < 24
    && Number(text.slice(14, 16)) < 60;
}

/**
 * A stamp a number of milliseconds later, by plain arithmetic with no time
 * zone: what a clock that showed the stamp shows after that long.
 */
export function stampAfter(stamp: string, milliseconds: number): string {
  const later = new Date(new Date(`${stamp}:00Z`).getTime() + milliseconds);

  return later.toISOString().slice(0, 16);
}

/** The day of a stamp: "2026-12-24". */
export function stampDay(stamp: string): string {
  return stamp.slice(0, 10);
}

/** The time of a stamp: "14:30". */
export function stampTime(stamp: string): string {
  return stamp.slice(11, 16);
}

/**
 * The heading of a day on a timeline: "Today", "Yesterday", "Mon, Dec 21",
 * and with the year for a day of another year, "Mon, Dec 21, 2025".
 */
export function formatDayHeading(day: string, today: string): string {
  if (day === today) {
    return "Today";
  }

  if (day === addDays(today, -1)) {
    return "Yesterday";
  }

  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
    timeZone: "UTC",
  });
}

/** A day with its year: "Dec 21, 2026". */
export function formatDate(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** A time of day for a person to read: "14:30" is "2:30 PM". */
export function formatTime(time: string): string {
  const hours = Number(time.slice(0, 2));
  const half = hours < 12 ? "AM" : "PM";

  return `${hours % 12 === 0 ? 12 : hours % 12}:${time.slice(3, 5)} ${half}`;
}

/** Minutes as a duration: "45 min", "1 h", "1 h 30 min". */
export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  if (hours === 0) {
    return `${rest} min`;
  }

  if (rest === 0) {
    return `${hours} h`;
  }

  return `${hours} h ${rest} min`;
}

/* A body longer than this, or of more lines, is folded on a timeline. Three
   lines of the widest body hold fewer characters, so a folded body always
   has more to show. */
const FOLD_CHARACTERS = 280;

const FOLD_LINES = 3;

/** Whether a body is long enough that a timeline folds it to three lines. */
export function isLongBody(body: string | null): boolean {
  if (body === null) {
    return false;
  }

  return body.length > FOLD_CHARACTERS || body.split("\n").length > FOLD_LINES;
}

/** The page a query string names, counted from 1. Text that is no page is 1. */
export function pageNumber(value: unknown): number {
  const given = typeof value === "string" ? Math.trunc(Number(value)) : 1;

  return Number.isSafeInteger(given) && given >= 1 ? given : 1;
}

/** The number of the last page of a list of total rows, at least 1. */
export function lastPage(total: number, pageSize: number): number {
  return Math.max(Math.ceil(total / pageSize), 1);
}

/**
 * The query string of a list with its filters and its page, as a link
 * relative to the page it is on: `?kind=call&page=2`. An empty filter and
 * page 1 are left out, so the first page with no filter is `?`, which a
 * browser reads as the page's own address with no query.
 */
export function listQuery(filters: Record<string, string>, page: number = 1): string {
  const query: string[] = [];

  for (const [name, value] of Object.entries(filters)) {
    if (value !== "") {
      query.push(`${name}=${encodeURIComponent(value)}`);
    }
  }

  if (page > 1) {
    query.push(`page=${page}`);
  }

  return `?${query.join("&")}`;
}

/** "1 activity", "12 activities". */
export function activityCount(count: number): string {
  return count === 1 ? "1 activity" : `${count} activities`;
}
