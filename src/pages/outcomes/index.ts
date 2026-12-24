import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { CrmActivitiesAction, OutcomeWithUse } from "../../models";
import { listOutcomes } from "../../outcomes";

/** What the outcomes page shows. title is the page's title, for the app's <title>. */
export interface OutcomesData {
  title: string;

  /** Every outcome with how many activities have it, calls before meetings. */
  outcomes: OutcomeWithUse[];
}

/**
 * Loads the outcomes page: the results a call or a meeting can have. It
 * has a route's signature, so an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): OutcomesData {
  authorize(CrmActivitiesAction.ManageOutcomes);

  return {
    title: "Activity Outcomes",
    outcomes: listOutcomes(),
  };
}
