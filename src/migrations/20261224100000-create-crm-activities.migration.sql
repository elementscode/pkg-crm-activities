-- create crm activities
--
-- What a sales team did, in its own schema. crmActivities.activities is one
-- thing a person did and logged by hand: a call, a meeting, a note, or an
-- email that was sent or received. crmActivities.activitySubjects says which
-- records of the app an activity is about, one row for each record, so one
-- call can be about a person, a deal and a company. crmActivities.outcomes
-- is the short list of results a call or a meeting can have, which an admin
-- edits. A column that ends in At is an instant. Nothing derived is stored,
-- except the search column, which Postgres computes from its own row.
--
-- Every statement can run twice without error, and names only the
-- crmActivities schema.

create schema if not exists crmActivities;

create or replace function crmActivities.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create table if not exists crmActivities.outcomes (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- The kind of activity the outcome is a result of: a call or a meeting.
  -- The list is the values of ActivityKind in src/models.ts.
  kind text not null constraint outcomesKindCheck check (
    kind in ('call', 'meeting', 'note', 'email', 'system')
  ),
  name text not null,

  -- Where the outcome stands in the list of its kind, counted from 1.
  position integer not null,

  -- When the outcome was taken off the list a person picks from. Activities
  -- that have it keep it. Null is an outcome that is offered.
  archivedAt timestamptz,

  -- Of the kinds, only these two have outcomes.
  constraint outcomesKind check (kind = 'call' or kind = 'meeting'),
  constraint outcomesNameGiven check (btrim(name) <> ''),
  constraint outcomesPosition check (position >= 1),

  -- Two outcomes of a kind never share a place. The rule is checked at
  -- commit, so two outcomes can trade places inside one transaction.
  constraint outcomesKindPosition unique (kind, position) deferrable initially deferred,

  -- The pair an activity references, so the database holds that a call has
  -- the outcome of a call and a meeting the outcome of a meeting.
  constraint outcomesIdKind unique (id, kind)
);

-- A kind has one outcome of a name, whatever its capitals.
create unique index if not exists outcomesKindName
  on crmActivities.outcomes (kind, lower(name));

create or replace trigger outcomesTouchUpdatedAt
  before update on crmActivities.outcomes
  for each row execute function crmActivities.touchUpdatedAt();

create table if not exists crmActivities.activities (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- call is a phone or video call. meeting is a meeting in person or online.
  -- note is something a person wrote down. email is an email a person sent
  -- or received and logged here: nothing in this schema sends one. system is
  -- a line the app's own code wrote about something that happened to a
  -- record, such as a deal moved to another stage: no person logs or changes
  -- one. The list is the values of ActivityKind in src/models.ts.
  kind text not null constraint activitiesKindCheck check (
    kind in ('call', 'meeting', 'note', 'email', 'system')
  ),

  -- When the call, the meeting or the email happened, or when the note was
  -- written.
  occurredAt timestamptz not null,

  -- The person who wrote the entry, a row of auth.users. A plain id the app
  -- fills and not a foreign key, because the users are another package.
  loggedByUserId uuid not null,

  -- The person who made the call or held the meeting, a row of auth.users.
  -- A plain id the app fills and not a foreign key. It differs from
  -- loggedByUserId when one person logs for another.
  doneByUserId uuid not null,
  subject text not null,

  -- Plain text. Null is an entry with a subject and nothing more.
  body text,

  -- How long a call or a meeting took. Null is not said.
  durationMinutes integer,

  -- How a call or a meeting went. Null is not said.
  outcomeId uuid,

  -- The words of the subject and the body, for the search of the activities
  -- page. Postgres computes it from this row.
  search tsvector generated always as (
    to_tsvector('simple', subject || ' ' || coalesce(body, ''))
  ) stored,

  -- The outcome and the kind are referenced together, so an activity's
  -- outcome is always an outcome of its kind. The match is simple, so an
  -- activity with a null outcomeId is not checked against any outcome.
  constraint activitiesOutcome foreign key (outcomeId, kind)
    references crmActivities.outcomes (id, kind) on delete restrict,
  constraint activitiesSubjectGiven check (btrim(subject) <> ''),
  constraint activitiesBodyGiven check (btrim(body) <> ''),
  constraint activitiesDuration check (durationMinutes between 1 and 1440),

  -- Only a call or a meeting has a duration or an outcome.
  constraint activitiesCallOrMeeting check (
    kind = 'call'
    or kind = 'meeting'
    or (durationMinutes is null and outcomeId is null)
  )
);

-- The order of the activities page, and the range a period reads.
create index if not exists activitiesOccurredAt
  on crmActivities.activities (occurredAt desc, id desc);

create index if not exists activitiesDoneByUserId
  on crmActivities.activities (doneByUserId, occurredAt desc);

create index if not exists activitiesKind
  on crmActivities.activities (kind, occurredAt desc);

-- The columns of the activitiesOutcome foreign key, in its order.
create index if not exists activitiesOutcomeIdKind
  on crmActivities.activities (outcomeId, kind);

create index if not exists activitiesSearch
  on crmActivities.activities using gin (search);

create or replace trigger activitiesTouchUpdatedAt
  before update on crmActivities.activities
  for each row execute function crmActivities.touchUpdatedAt();

create table if not exists crmActivities.activitySubjects (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- A subject is part of its activity, and goes when the activity goes.
  activityId uuid not null references crmActivities.activities (id) on delete cascade,

  -- What kind of record the activity is about, in a word the app chooses,
  -- such as company, person or deal. The app defines the kinds, so this is
  -- text held to the form of one lowercase word and not an enum.
  subjectKind text not null,

  -- The record the activity is about: a row of a table of the app or of
  -- another package, which subjectKind names. A plain id the app fills and
  -- not a foreign key.
  subjectId uuid not null,

  constraint activitySubjectsKindForm check (subjectKind ~ '^[a-z][a-z0-9]{0,39}$'),

  -- An activity names a record once.
  constraint activitySubjectsOnce unique (activityId, subjectKind, subjectId)
);

-- Every activity about one record: the read of a timeline, and of the
-- latest activity of many records at once.
create index if not exists activitySubjectsSubject
  on crmActivities.activitySubjects (subjectKind, subjectId, activityId);

create or replace trigger activitySubjectsTouchUpdatedAt
  before update on crmActivities.activitySubjects
  for each row execute function crmActivities.touchUpdatedAt();

-- Holds that every activity is about at least one record. It runs at
-- commit, so an activity and its subjects are written in one transaction in
-- any order. For a subject that was deleted it looks at the activity the
-- subject belonged to, and passes when that activity is gone too.
create or replace function crmActivities.requireSubject()
returns trigger
language plpgsql
as $$
declare
  checkedId uuid;
begin
  if tg_table_name = 'activities' then
    checkedId := new.id;
  else
    checkedId := old.activityId;
  end if;

  if exists (select 1 from crmActivities.activities a where a.id = checkedId)
    and not exists (select 1 from crmActivities.activitySubjects s where s.activityId = checkedId)
  then
    raise exception 'Activity % is about no record. An activity names at least one.', checkedId
      using errcode = 'check_violation';
  end if;

  return null;
end;
$$;

do $$
begin
  create constraint trigger activitiesRequireSubject
    after insert on crmActivities.activities
    deferrable initially deferred
    for each row execute function crmActivities.requireSubject();
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create constraint trigger activitySubjectsRequireSubject
    after delete on crmActivities.activitySubjects
    deferrable initially deferred
    for each row execute function crmActivities.requireSubject();
exception
  when duplicate_object then null;
end;
$$;

-- Tells every open timeline that a row it shows was written. A timeline is
-- a live view of crmActivities.activitySubjects, and each app server
-- listens on the channel named below. The message is the id of a subject
-- row, and the app server reads the row before a browser is sent it. A
-- written subject row is one message. A changed activity is one message for
-- each record it is about, so the timeline of each of them shows the
-- change. With this trigger a write from any place is live: a page, a job,
-- an import, or SQL typed by hand.
create or replace function crmActivities.notifyTimelines()
returns trigger
language plpgsql
as $$
declare
  written record;
begin
  if tg_table_name = 'activities' then
    for written in
      select s.id
      from crmActivities.activitySubjects s
      where s.activityId = new.id
    loop
      perform pg_notify(
        channel_name('crmActivities.activitySubjects'),
        json_build_object('op', 'update', 'id', written.id)::text
      );
    end loop;

    return null;
  end if;

  written := coalesce(new, old);

  perform pg_notify(
    channel_name('crmActivities.activitySubjects'),
    json_build_object('op', lower(tg_op), 'id', written.id)::text
  );

  return null;
end;
$$;

create or replace trigger activitiesNotifyTimelines
  after update on crmActivities.activities
  for each row execute function crmActivities.notifyTimelines();

create or replace trigger activitySubjectsNotifyTimelines
  after insert or delete on crmActivities.activitySubjects
  for each row execute function crmActivities.notifyTimelines();

-- The outcomes a new app starts with. They are written once, into an empty
-- table, so an admin's own list is never added to.
insert into crmActivities.outcomes (
  kind,
  name,
  position
)
select
  starting.kind,
  starting.name,
  starting.position
from (
  values
    ('call', 'Connected', 1),
    ('call', 'Left voicemail', 2),
    ('call', 'No answer', 3),
    ('call', 'Wrong number', 4),
    ('meeting', 'Held', 1),
    ('meeting', 'Rescheduled', 2),
    ('meeting', 'No show', 3)
) as starting (kind, name, position)
where not exists (select 1 from crmActivities.outcomes);
