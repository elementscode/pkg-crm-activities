import { ValidationError } from "@elements/app";
import { SubjectRef, isDay, isSubjectKind, sameSubject } from "./models";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether text has the shape of a row id. Any other text names no row, and
 * is refused before it reaches the database as a malformed id.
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
