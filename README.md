![The activities page: calls, meetings, notes and emails the sales team logged, newest first, each linked to its company, deal and person.](.github/crm-activities.png)

# @elements/crm-activities

A record of what a sales team did with a company, a person or a deal. An
activity is a call, a meeting, a note, or an email that a person sent or
received and logged by hand. The package gives an app a live timeline
template for any record the app has, a page that lists what the team logged,
and a page that manages the outcomes of calls and meetings.

A record is a row of the app or of another package. This package stores the
record's kind, a word the app chooses such as `company`, and the record's id,
so a timeline can be put on any record.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/crm-activities
```

Or tell your agent to add `@elements/crm-activities` to your app.

## Integration

### Install

```bash Terminal
elements install @elements/crm-activities
```

### Config Keys

None.

### Setup

```ts setup/packages.ts
import * as auth from "@elements/auth";
import * as crmActivities from "@elements/crm-activities";
import { CrmActivitiesAction } from "@elements/crm-activities/models";

crmActivities.configure({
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
});
```

These two hooks make the timeline and both pages work, and this call takes
both from `@elements/auth`. Every page and function is for a signed-in user:
with nobody signed in the package throws an `AuthError` before it
asks `authorize`. Each id is a UUID.

### Routes

```ts index.ts
import activities from "#app/pages/activities";
import company from "#app/pages/company";

app.route("/activities", activities);
app.route("/companies/:id", company);
```

The timeline goes on a page of the app. The route calls `loadTimeline` with
the record, and the template draws `<ActivityTimeline>`:

```ts app/pages/company/index.ts
import { Request, Response } from "@elements/app";
import { loadTimeline } from "@elements/crm-activities";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    timeline: loadTimeline({ kind: "company", id: req.params.id }),
  });
}
```

```ehtml app/pages/company/template.ehtml
import "./style.css";
import type { TimelineData } from "@elements/crm-activities/models";
import { ActivityTimeline } from "@elements/crm-activities/templates/activity-timeline";

<html lang="en" (timeline: TimelineData)>
  <head><title>Company</title></head>
  <body>
    <main class="page-shell">
      <ActivityTimeline
        data={timeline}
        links={{ subject: (kind, id) => (kind === "company" ? `/companies/${id}` : null) }}
      />
    </main>
  </body>
</html>
```

```css app/pages/company/style.css
@import "#app/shared/styles/page.css";
```

`links.subject` returns the address of a record's page, or `null` for a
record the app has no page for. A package page has the same three files, with
the folder's name in the two import paths, the tag and the data type:

```ts app/pages/activities/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/crm-activities/pages/activities";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/activities/template.ehtml
import "./style.css";
import type { ActivitiesData } from "@elements/crm-activities/pages/activities";
import { Activities } from "@elements/crm-activities/pages/activities/template";

<html lang="en" (data: ActivitiesData)>
  <head><title>{data.title}</title></head>
  <body>
    <main class="page-shell">
      <Activities {data} links={{ subject: (kind, id) => `/${kind}/${id}` }} />
    </main>
  </body>
</html>
```

| Folder | Route | Template | Required `links` |
|---|---|---|---|
| `activities` | `/activities` | `<Activities>` | `subject: (kind, id) => string \| null` |
| `outcomes` | `/outcomes` | `<Outcomes>` | none: the template takes `data` alone |

### Menu

| Path | Label | Icon |
|---|---|---|
| `/activities` | Activities | `list` |
| `/outcomes` | Activity Outcomes | `settings` |

### Hooks

An app with users passes the five hooks. This `authorize` lets a person with
the `staff` role change the entries they logged and one with the `manager`
role change every entry:

```ts setup/packages.ts
import { db } from "@elements/app";
import * as auth from "@elements/auth";
import * as crmActivities from "@elements/crm-activities";
import { CrmActivitiesAction } from "@elements/crm-activities/models";
import type { CrmActivitiesRequest } from "@elements/crm-activities/models";
import { USERS, labelsOf } from "#app/shared/records";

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

crmActivities.configure({
  authorize,
  currentUserId: () => auth.currentUser()?.id ?? null,
  users: () => USERS,
  subjects: labelsOf,
  createFollowUp: (followUp) => {
    db.query`
      insert into followUps (
        title,
        dueOn,
        userId,
        activityId
      ) values (
        ${followUp.title},
        ${followUp.dueOn}::date,
        ${followUp.userId},
        ${followUp.activity.id}
      )
    `;
  },
});
```

`USERS` is the app's `{ id, name }[]`, and `labelsOf` returns
`{ kind, id, name }` for each record it is given. `createFollowUp` writes the
next step a person added while logging. An app with `@elements/work-tasks`
calls that package's `recordTask` in the hook. Passing `createFollowUp`
adds the next step fields to the log form.

## Related Packages

Calls, meetings, notes and emails are logged by hand: an activity is one
logged event, and an activity of the kind `email` is a line a person wrote
about an email. `@elements/email` sends mail. A next step goes to the app's
`createFollowUp` hook, and `@elements/work-tasks` keeps it as a task.
`@elements/work-chat` has the conversation on a record, with mentions.

## Templates

`@elements/crm-activities/templates/activity-timeline` exports
`<ActivityTimeline>`:

| Attribute | Type | What it is |
|---|---|---|
| `data` | `TimelineData` | What `loadTimeline(subject)` returned. |
| `links` | `ActivityTimelineLinks` | `{ subject: (kind, id) => string \| null }`. Required. |
| `related` | `SubjectLabel[]` | Other records an activity logged on this page can also be about, such as a person's company and deals. The log form offers each as a checkbox. Default none. |
| `title` | `string` | The heading. Default `"Activity"`, and `""` draws none. |
| `onChange` | `(change: TimelineChange) => void` | Called in the browser after the person using the timeline logged, changed or deleted an entry and the server saved it: `{ kind, entry, followUp }`, where `kind` is a `TimelineChangeKind` and `followUp` is the next step created with a logged entry, or `null`. A page reads again what it shows from other packages, such as the record's open tasks. Default does nothing. |

The timeline shows the record's activities, the latest first, under a
heading for each day. A body over 280 characters or three lines is folded
with a Show more button. "Show earlier" loads the 25 activities before the
ones shown. Edit opens a dialog, and Delete asks first. A system entry is
one small grey line with no buttons, and a "Show updates" checkbox hides
the system entries. Days and times are the app server's clock.

`templates/activity-entry` exports `<ActivityEntry>`, the one row both the
timeline and the activities page draw.

## Live Updates

The timeline's rows are a LiveTable view of the record
(`elements man livetable`). An entry a person logs is drawn in that person's
browser before the server answers, and removed again if the server refuses
it. Every other browser with the record's timeline open receives the new,
changed or deleted entry over its WebSocket, on every app server, with no
polling. In a test with two browsers on one machine the entry appeared in the
second browser 23 to 53 milliseconds after the click in the first.

When a reader has scrolled past the start of the list, a new entry from
another person is not drawn. A "1 new activity" button appears at the top of
the list, and pressing it draws the waiting entries.

A browser receives the rows of one record only, and only after `authorize`
returned true for `Read` with that record. Each write from a browser runs
`authorize` again on the server. Triggers in the migration notify the
timelines for a write from any code, so `recordActivity` in a job and SQL
typed by hand update open timelines too.

## Exports

Each function is exported from `@elements/crm-activities`. A day is a string
such as `"2026-12-21"`, and an id is a UUID.

| Function | What it does | Access |
|---|---|---|
| `loadTimeline(subject: SubjectRef): TimelineData` | Opens the live view of a record's activities. Calls `authorize` with `Read` and the record. | checks access itself |
| `timelineDetails(subject, rowIds): TimelineDetails` | `@rpc`. The names and the edit permission for rows a timeline received after it loaded. | checks access itself |
| `logActivity(input): Activity` | `@rpc`. Logs as the current user: `{ kind, subject, subjects: [{ kind, id }] }` with the optional `occurredAt`, `doneByUserId`, `body`, `durationMinutes` and `outcomeId`. | checks access itself |
| `updateActivity(id, changes: ActivityChanges): Activity` | `@rpc`. Changes any of the fields above. A field left out keeps its value. | checks access itself |
| `deleteActivity(id): void` | `@rpc`. Deletes the activity from every record it is about. | checks access itself |
| `recordActivity(input: NewActivity)`, `changeActivity(id, changes)`, `removeActivity(id)` | The same three writes, for a seed, an import or a job. `recordActivity` takes `loggedByUserId`. With `kind: ActivityKind.System` it writes a system entry, a line about what the app did to a record, such as "Moved to Proposal by Imogen". No other function writes a system entry, and none changes one. | the caller authorizes |
| `findActivity(id): Activity` | One activity, or a `NotFoundError`. | the caller authorizes |
| `listActivitiesPage(filter, page, pageSize)` | `{ rows, total }`, the latest first. The filter is any of `{ kind, doneByUserId, fromOn, toOn, search, subject }`. With no `kind` the system entries are left out. | the caller authorizes |
| `latestActivityAt(kind, ids): Record<string, Date>` | When the latest activity about each record happened, for many ids in one query. A record with no activity has no entry. A system entry is not counted, so a deal the app moved still reads as a deal nobody contacted. | the caller authorizes |
| `countByKind(fromOn, toOn)`, `countByUser(fromOn, toOn)`, `countByDay(fromOn, toOn)` | `{ kind, count }[]`, `{ userId, count }[]` and `{ day, count }[]` for a period. `countByDay` has a row for every day. The counts leave out system entries. | the caller authorizes |
| `forgetSubject(subject): number` | Takes a deleted record off every activity, deletes the activities about that record alone and returns how many. | the caller authorizes |
| `listOutcomes()`, `offeredOutcomes()`, `recordOutcome(input)` | Every outcome with its `activityCount`, the outcomes a person picks from, and a write for a seed. | the caller authorizes |
| `saveOutcome`, `removeOutcome`, `restoreOutcome`, `moveOutcome` | `@rpc`. The writes of the outcomes page. Each returns every outcome. | checks access itself |

`@elements/crm-activities/models` exports the types, the enums and functions
that also run in the browser, `kindName`, `formatDuration`, `formatTime` and
`formatDayHeading` among them.

## Hooks

The package awaits each hook. `authorize` and `currentUserId` are required.

| Hook | Type | What the app supplies |
|---|---|---|
| `authorize` | `(action: CrmActivitiesAction, about: CrmActivitiesRequest) => boolean \| Promise<boolean>` | `true` to allow the action. Any other answer, and no hook, is a `ForbiddenError`. An error the hook throws is thrown on unchanged. `about.subject` is the record for `Read` and `Log`. `about.activity` is `{ loggedByUserId, doneByUserId }` for `Change`. |
| `currentUserId` | `() => string \| null \| Promise<string \| null>` | The signed-in person's id, who is logging. `null` is nobody, and every page and function then throws an `AuthError`. |
| `users` | `() => UserOption[] \| Promise<UserOption[]>` | The team as `{ id, name }`, for names, the "Done by" choice and the person filter. |
| `subjects` | `(subjects: SubjectRef[]) => SubjectLabel[] \| Promise<SubjectLabel[]>` | The name of each record, called once for a page. A record left out is shown as its kind. |
| `createFollowUp` | `(followUp: FollowUpRequest) => unknown` | Creates the next step: `{ title, dueOn, userId, activity }`. It runs in the `db.tx()` that writes the activity, so a throw undoes the activity. |

## Pages

`activities` reads the queries `q` (words of the subject or the body),
`kind`, `person` (a user id), `period` (`today`, `7`, `30`, `month` or
`year`) and `page`. It lists 50 activities a page. `outcomes` lists the call
outcomes and the meeting outcomes in the order a person picks from, with a
form that adds or renames one. Removing an outcome that activities have
keeps the outcome on those activities and stops offering it.

## Permissions

| `CrmActivitiesAction` | Functions it guards |
|---|---|
| `Read` | `loadTimeline` and `timelineDetails`, for one record. Each other record an entry is about is asked for once. One the person may not read is drawn as its kind, as text with no link, and its id and its name stay on the server: a row of the live view names the timeline's own record alone, and `TimelineDetails.about` gives the other records of each row to the person reading. A change the person saves keeps those records on the activity. |
| `ReadAll` | The `load` of the activities page. |
| `Log` | `logActivity` and a timeline's log form, for each record. |
| `Change` | `updateActivity`, `deleteActivity` and a timeline's Edit and Delete, for one activity. |
| `ManageOutcomes` | The `load` of the outcomes page and its four writes. |

The person who did an activity is the signed-in person. A log or a change
that names another person asks `Change` with that person as both
`loggedByUserId` and `doneByUserId`, and the person is one the `users` hook
returns. A hook that lets a manager change every entry lets a manager log
for the team, and the "Done by" choice then lists the team.

## Tables

Schema `crmActivities`. Every table has `id`, `createdAt` and `updatedAt`.
The id of a user or a record has no foreign key.

| Table | Columns |
|---|---|
| `activities` | `kind`, `occurredAt`, `loggedByUserId`, `doneByUserId`, `subject`, `body` (plain text or null), `durationMinutes` (1 to 1440, a call or a meeting only), `outcomeId` (an outcome of the same kind, a call or a meeting only), `search` (computed by Postgres from the subject and the body). |
| `activitySubjects` | `activityId`, `subjectKind` (one lowercase word), `subjectId`. An activity names a record once and names at least one record. |
| `outcomes` | `kind` (`call` or `meeting`), `name` (unique per kind without regard to case), `position` (unique per kind), `archivedAt` (set when it is no longer offered). An outcome an activity has cannot be deleted. |

The migration adds four call outcomes and three meeting outcomes to an empty
`outcomes` table.

## Values

| Column | TypeScript enum | Values |
|---|---|---|
| `activities.kind`, `outcomes.kind` | `ActivityKind` | `call`, `meeting`, `note`, `email`, `system` |

## Tests

`elements test` runs the package's tests.
