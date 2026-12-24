import { ValidationError, test, assert, equal, throws } from "@elements/app";
import { findActivity, updateActivity } from "./activities";
import { CrmActivitiesAction } from "./models";
import { BEN, note, record, setUp } from "./test-data";

test("kept", () => {
  test("updateActivity with subjects replaces the records the caller may read and keeps the ones the caller may not", () => {
    const company = record("company");
    const other = record("company");
    const deal = record("deal");

    setUp();

    const logged = note(company, { subject: "Kept held", subjects: [company, deal] });

    // Ben changes and logs everything, and reads companies alone.
    setUp({
      currentUserId: () => BEN.id,

      authorize: (action, about) => {
        return action !== CrmActivitiesAction.Read || about.subject?.kind === "company";
      },
    });

    const moved = updateActivity(logged.id, { subjects: [other] });

    equal(findActivity(logged.id).subjects, [other, deal]);
    equal(moved.subjects, [other]);

    // A change names at least one record, and one that names none changes nothing.
    const err = throws(() => updateActivity(logged.id, { subjects: [] }));

    assert(err instanceof ValidationError, `threw ${err}`);
    equal(err.message, "An activity is about at least one record.");
    equal(findActivity(logged.id).subjects, [other, deal]);
  });
});
