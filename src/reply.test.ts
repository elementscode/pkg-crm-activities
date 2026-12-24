import { test, equal } from "@elements/app";
import { findActivity, updateActivity } from "./activities";
import { CrmActivitiesAction, sameSubject } from "./models";
import { BEN, note, record, setUp } from "./test-data";

test("reply", () => {
  test("updateActivity returns the activity with the records the caller may read, and the activity keeps every record", () => {
    const company = record("company");
    const deal = record("deal");

    setUp();

    const logged = note(company, { subject: "Reply held", subjects: [company, deal] });

    // Ben changes and logs everything, and reads the company alone.
    setUp({
      currentUserId: () => BEN.id,

      authorize: (action, about) => {
        if (action === CrmActivitiesAction.Read) {
          return about.subject !== undefined && sameSubject(about.subject, company);
        }

        return true;
      },
    });

    const renamed = updateActivity(logged.id, { subject: "Reply renamed" });

    equal(renamed.subject, "Reply renamed");
    equal(renamed.subjects, [company]);
    equal(findActivity(logged.id).subjects, [company, deal]);

    // The same for a change that names the records.
    const named = updateActivity(logged.id, { subjects: [deal, company] });

    equal(named.subjects, [company]);
    equal(findActivity(logged.id).subjects, [company, deal]);
  });
});
