import { NotFoundError, ValidationError } from "@elements/app";
import { SubjectRef, isDay, isSubjectKind, sameSubject } from "./models";

/* The shape of a row id, as the database writes one: lower case, with
   nothing around it. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Whether a value is the text of a row id. Any other value names no row,
 * and is refused before it reaches the database as a malformed id. A value
 * is never converted: an array, a number, an object and a text with spaces
 * or capitals are not ids.
 */
export function isId(text: unknown): text is string {
  return typeof text === "string" && ID.test(text);
}

/** The id, or a ValidationError that says what the id was for. */
export function checkedId(text: unknown, what: string): string {
  if (!isId(text)) {
    throw new ValidationError(`${what} needs an id, a UUID.`);
  }

  return text;
}

/**
 * The id of a row a caller sent to a function a browser reaches, or a
 * NotFoundError with the sentence of an id no row has. The function reads
 * the id with it once, at its entry, before the authorize hook is asked, so
 * the id the hook is asked about and the id written are this one value.
 */
export function sentId(value: unknown, sentence: string): string {
  if (!isId(value)) {
    throw new NotFoundError(sentence);
  }

  return value;
}

/**
 * The person a caller says did an activity, read once at the entry of the
 * function that takes it: undefined when it is left out, or the person's id.
 */
export function sentDoer(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  return checkedId(value, "The person who did the activity");
}

/**
 * The outcome a caller gives an activity, read once at the entry of the
 * function that takes it: left out, null or empty text as it was sent, or
 * the outcome's id.
 */
export function sentOutcome(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") {
    return value;
  }

  return sentId(value, "No outcome has that id.");
}

/** The day, or a ValidationError that names the field. */
export function checkedDay(text: unknown, what: string): string {
  if (!isDay(text)) {
    throw new ValidationError(`${what} must be a day such as 2026-12-21.`);
  }

  return text;
}

/** What a person typed in an optional text field, or null when it was left empty. */
export function typed(text: string | null | undefined): string | null {
  const trimmed = (text ?? "").trim();

  return trimmed === "" ? null : trimmed;
}

/** What a person typed in a field that must be filled, or a ValidationError that names it. */
export function required(text: string | null | undefined, what: string): string {
  const given = typed(text);

  if (given === null) {
    throw new ValidationError(`${what} is required.`);
  }

  return given;
}

/** A record an activity is about, or a ValidationError that says what is wrong with it. */
export function checkedSubject(subject: SubjectRef | null | undefined): SubjectRef {
  if (!subject || !isSubjectKind(subject.kind)) {
    throw new ValidationError(
      "The kind of a record is one lowercase word of letters and digits, such as company.",
    );
  }

  return { kind: subject.kind, id: checkedId(subject.id, "A record") };
}

/**
 * The records an activity is about, each checked and named once, or a
 * ValidationError when there is none.
 */
export function checkedSubjects(subjects: SubjectRef[] | null | undefined): SubjectRef[] {
  const checked: SubjectRef[] = [];

  for (const subject of subjects ?? []) {
    const ref = checkedSubject(subject);

    if (!checked.some((each) => sameSubject(each, ref))) {
      checked.push(ref);
    }
  }

  if (checked.length === 0) {
    throw new ValidationError("An activity is about at least one record.");
  }

  return checked;
}
