import { Request, Response } from "@elements/app";
import { listActivitiesPage } from "../../activities";
import { isId } from "../../checks";
import { ACTIVITIES_PAGE_SIZE, authorize, userOptions } from "../../configure";
import {
  ActivityFilter,
  ActivityKind,
  ActivityRow,
  CrmActivitiesAction,
  UserOption,
  addDays,
  isKind,
  lastPage,
  localStamp,
  pageNumber,
  stampDay,
} from "../../models";

/** The periods the page offers, as the query string names them. Empty is every day. */
export const PERIODS = ["today", "7", "30", "month", "year"];

/** The page's filters as the query string holds them. Empty is no filter. */
export interface ActivitiesFilter {
  /** An activity kind. */
  kind: string;

  /** The id of the person who did the activities. */
  person: string;

  /** One of PERIODS. */
  period: string;

  /** The words searched for in the subject and the body. */
  q: string;
}

/**
 * What the activities page shows: one page of what the team logged, the
 * latest first. title is the page's title, for the app's <title>.
 */
export interface ActivitiesData {
  title: string;

  /** Today on the app server's clock. */
  today: string;
  rows: ActivityRow[];
  users: UserOption[];
  filter: ActivitiesFilter;

  /** The page of the list, counted from 1. */
  page: number;
  pageSize: number;

  /** How many activities pass the filter. */
  total: number;
}

/**
 * The addresses the activities page links to. The app's page passes them
 * to the template as `links`.
 */
export interface ActivitiesLinks {
  /**
   * The app's page of one record, from its kind and id. null for a record
   * the app has no page for, and its name is then text with no link.
   */
  subject: (kind: string, id: string) => string | null;
}

/* The first day of a period that ends today. Undefined for every day. */
function periodStart(period: string, today: string): string | undefined {
  if (period === "today") {
    return today;
  }

  if (period === "7" || period === "30") {
    return addDays(today, 1 - Number(period));
  }

  if (period === "month") {
    return `${today.slice(0, 7)}-01`;
  }

  if (period === "year") {
    return `${today.slice(0, 4)}-01-01`;
  }

  return undefined;
}

/**
 * Loads the activities page. The query narrows it: `kind` is an activity
 * kind, and with none the system entries are left out, `person` the id of who did the activities, `period` one of
 * `today`, `7`, `30`, `month` and `year`, and `q` words of the subject or
 * the body. `page` is the page of the list. It has a route's signature, so
 * an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): ActivitiesData {
  authorize(CrmActivitiesAction.ReadAll);

  const query = req.query ?? {};
  const today = stampDay(localStamp(new Date()));

  const filter: ActivitiesFilter = {
    kind: isKind(query.kind) || query.kind === ActivityKind.System ? query.kind : "",
    person: isId(query.person) ? query.person : "",
    period: PERIODS.includes(String(query.period)) ? String(query.period) : "",
    q: typeof query.q === "string" ? query.q.trim().slice(0, 200) : "",
  };

  const narrowed: ActivityFilter = {
    kind: filter.kind === "" ? undefined : filter.kind as ActivityKind,
    doneByUserId: filter.person || undefined,
    fromOn: periodStart(filter.period, today),
    search: filter.q || undefined,
  };

  let page = pageNumber(query.page);
  let list = listActivitiesPage(narrowed, page, ACTIVITIES_PAGE_SIZE);

  // A page past the last one, as an old link can ask for, shows the last.
  if (list.rows.length === 0 && list.total > 0) {
    page = lastPage(list.total, ACTIVITIES_PAGE_SIZE);
    list = listActivitiesPage(narrowed, page, ACTIVITIES_PAGE_SIZE);
  }

  return {
    title: "Activities",
    today,
    rows: list.rows,
    users: userOptions(),
    filter,
    page,
    pageSize: ACTIVITIES_PAGE_SIZE,
    total: list.total,
  };
}
