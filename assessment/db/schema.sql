begin;
create schema assessment;
revoke all on schema assessment from public, anon, authenticated;

create table assessment.profiles (
  id uuid primary key references auth.users(id),
  email text unique not null check (email = lower(email)),
  full_name text not null,
  role text not null check (role in ('admin','candidate')),
  employee_id text, department text, designation text,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create table assessment.tests (
  id uuid primary key default gen_random_uuid(),
  configuration jsonb not null,
  status text not null default 'draft' check (status in ('draft','published','archived')),
  revision integer not null default 1,
  created_by uuid not null references assessment.profiles(id),
  created_at timestamptz not null default now()
);

create table assessment.questions (
  id uuid primary key default gen_random_uuid(),
  test_id uuid references assessment.tests(id) on delete cascade,
  position integer not null default 0,
  question jsonb not null,
  created_at timestamptz not null default now()
);
create index on assessment.questions(test_id, position);

create table assessment.test_invitations (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references assessment.tests(id),
  candidate_id uuid references assessment.profiles(id),
  email text not null check (email = lower(email)),
  full_name text not null,
  employee_id text, department text, designation text,
  status text not null default 'pending' check (status in ('pending','sent','delivered','opened','accepted','started','completed','revoked','expired')),
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  revoked_at timestamptz,
  unique(test_id, email),
  unique(test_id, candidate_id)
);
create index on assessment.test_invitations(email);

create table assessment.test_attempts (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references assessment.tests(id),
  candidate_id uuid not null references assessment.profiles(id),
  invitation_id uuid unique not null references assessment.test_invitations(id),
  status text not null default 'in_progress' check (status in ('in_progress','submitted','expired')),
  started_at timestamptz not null,
  expires_at timestamptz not null,
  submitted_at timestamptz,
  configuration_snapshot jsonb not null,
  question_order jsonb not null,
  session_id uuid not null,
  current_question uuid,
  last_activity timestamptz not null,
  connected boolean not null default true,
  result jsonb,
  unique(test_id, candidate_id)
);
create index on assessment.test_attempts(expires_at) where status = 'in_progress';

create table assessment.candidate_answers (
  attempt_id uuid not null references assessment.test_attempts(id),
  question_id uuid not null,
  answer jsonb not null,
  version integer not null check (version > 0),
  updated_at timestamptz not null default now(),
  primary key(attempt_id, question_id)
);

create table assessment.candidate_activity (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references assessment.profiles(id),
  attempt_id uuid references assessment.test_attempts(id),
  event_type text not null,
  question_id uuid,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on assessment.candidate_activity(attempt_id, created_at desc);

create table assessment.result_publications (
  test_id uuid primary key references assessment.tests(id),
  scheduled_at timestamptz not null,
  timezone text not null,
  simultaneous boolean not null,
  notify boolean not null,
  review boolean not null,
  published_at timestamptz,
  published_by uuid references assessment.profiles(id),
  cancelled_at timestamptz
);

create table assessment.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references assessment.profiles(id),
  action text not null,
  entity_id uuid,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table assessment.email_jobs (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid references assessment.test_invitations(id),
  kind text not null check (kind in ('invitation','resend','reminder','submission','results','signin')),
  recipient text not null,
  dedupe text unique not null,
  context jsonb not null default '{}',
  available_at timestamptz not null default now(),
  leased_until timestamptz,
  attempts integer not null default 0,
  sent_at timestamptz,
  provider_id text,
  last_error text
);
create index on assessment.email_jobs(available_at) where sent_at is null;

create table assessment.login_limits (
  scope text not null,
  bucket timestamptz not null,
  requests integer not null,
  primary key(scope, bucket)
);

-- Only this payload-free table is exposed to browser subscriptions.
create table public.assessment_updates (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null,
  attempt_id uuid,
  event_type text not null,
  created_at timestamptz not null default now()
);
create function public.assessment_is_admin() returns boolean
language sql stable security definer set search_path = pg_catalog
as $$ select exists (select 1 from assessment.profiles where id = auth.uid() and role = 'admin' and enabled) $$;
revoke all on function public.assessment_is_admin() from public, anon;
grant execute on function public.assessment_is_admin() to authenticated;
alter table public.assessment_updates enable row level security;
revoke all on table public.assessment_updates from public, anon, authenticated;
grant select on table public.assessment_updates to authenticated;
create policy admin_updates on public.assessment_updates for select to authenticated
  using ((select public.assessment_is_admin()));

do $$
declare relation record;
begin
  for relation in select tablename from pg_tables where schemaname = 'assessment' loop
    execute format('alter table assessment.%I enable row level security', relation.tablename);
  end loop;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.assessment_updates;
  end if;
end $$;

create function assessment.log_activity(a assessment.test_attempts, event text, question uuid default null, extras jsonb default '{}')
returns void language plpgsql set search_path = pg_catalog as $$
begin
  insert into assessment.candidate_activity(candidate_id,attempt_id,event_type,question_id,metadata)
    values(a.candidate_id,a.id,event,question,extras);
  insert into public.assessment_updates(test_id,attempt_id,event_type) values(a.test_id,a.id,event);
end $$;

create function assessment.safe_questions(questions jsonb) returns jsonb
language sql immutable set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(
    (q - array['correct','value','tolerance','partial','explanation','options','negative']) ||
    jsonb_build_object('options', coalesce((select jsonb_agg(o - 'correct' order by i)
      from jsonb_array_elements(q->'options') with ordinality as opts(o,i)), '[]'::jsonb))
    order by n), '[]'::jsonb)
  from jsonb_array_elements(questions) with ordinality as items(q,n)
$$;

create function assessment.score(questions jsonb, answers jsonb, config jsonb) returns jsonb
language plpgsql immutable set search_path = pg_catalog as $$
declare
  q jsonb; a jsonb; expected jsonb; chosen jsonb; correct boolean;
  awarded numeric; overlap integer; total numeric := 0; possible numeric := 0;
  right_count integer := 0; wrong_count integer := 0; blank_count integer := 0; review jsonb := '[]';
begin
  for q in select * from jsonb_array_elements(questions) loop
    a := answers->(q->>'id');
    possible := possible + (q->>'marks')::numeric;
    awarded := 0;
    correct := null;
    if a is null or a = 'null'::jsonb or a = '[]'::jsonb then
      blank_count := blank_count + 1;
    else
      if q->>'type' = 'number' then
        correct := abs((a #>> '{}')::numeric - (q->>'value')::numeric) <= (q->>'tolerance')::numeric;
        expected := q->'value';
      else
        select jsonb_agg(o->>'id' order by o->>'id') into expected
          from jsonb_array_elements(q->'options') o where (o->>'correct')::boolean;
        select jsonb_agg(v order by v) into chosen from jsonb_array_elements_text(a) v;
        correct := chosen = expected;
        if not correct and q->>'type' = 'multiple' and (q->>'partial')::boolean and chosen <@ expected then
          overlap := jsonb_array_length(chosen);
          awarded := round((q->>'marks')::numeric * overlap / jsonb_array_length(expected), 4);
        end if;
      end if;
      if correct then
        right_count := right_count + 1;
        awarded := (q->>'marks')::numeric;
      else
        wrong_count := wrong_count + 1;
        if awarded = 0 and (config->>'negativeMarking')::boolean then awarded := -(q->>'negative')::numeric; end if;
      end if;
    end if;
    if a is null or a = 'null'::jsonb or a = '[]'::jsonb then
      if q->>'type' = 'number' then expected := q->'value';
      else
        select jsonb_agg(o->>'id' order by o->>'id') into expected
          from jsonb_array_elements(q->'options') o where (o->>'correct')::boolean;
      end if;
    end if;
    total := total + awarded;
    review := review || jsonb_build_array(jsonb_build_object('id',q->'id','answer',a,'correct',correct,
      'expected',expected,'marks',awarded,'explanation',q->'explanation'));
  end loop;
  return jsonb_build_object('score', total, 'total', possible, 'percentage', coalesce(round(100 * total / nullif(possible,0),2),0),
    'correct',right_count,'incorrect',wrong_count,'unanswered',blank_count,
    'passed', total >= (config->>'passingMarks')::numeric,'review',review);
end $$;

create function assessment.finalize(a assessment.test_attempts, at_time timestamptz) returns assessment.test_attempts
language plpgsql set search_path = pg_catalog as $$
declare saved jsonb;
begin
  if a.status <> 'in_progress' then return a; end if;
  perform 1 from assessment.result_publications where test_id=a.test_id for update;
  select coalesce(jsonb_object_agg(question_id,answer),'{}') into saved from assessment.candidate_answers where attempt_id = a.id;
  update assessment.test_attempts set
    status = case when at_time >= expires_at then 'expired' else 'submitted' end,
    submitted_at = least(at_time, expires_at), connected = false, last_activity = at_time,
    result = assessment.score(a.question_order,saved,a.configuration_snapshot)
    where id = a.id returning * into a;
  update assessment.test_invitations set status = 'completed' where id = a.invitation_id;
  perform assessment.log_activity(a, 'attempt.' || a.status);
  insert into assessment.email_jobs(invitation_id,kind,recipient,dedupe,context)
    select id,'submission',email,'submission:' || a.id, jsonb_build_object('title',a.configuration_snapshot->>'title')
    from assessment.test_invitations where id = a.invitation_id on conflict(dedupe) do nothing;
  insert into assessment.email_jobs(invitation_id,kind,recipient,dedupe,context)
    select i.id,'results',i.email,'results:' || a.id,jsonb_build_object('title',a.configuration_snapshot->>'title')
    from assessment.test_invitations i join assessment.result_publications p on p.test_id=i.test_id
    where i.id = a.invitation_id and p.published_at is not null and p.notify on conflict(dedupe) do nothing;
  return a;
end $$;

create function assessment.publish_result(test uuid, actor uuid default null) returns boolean
language plpgsql set search_path = pg_catalog as $$
declare release assessment.result_publications;
begin
  select * into release from assessment.result_publications where test_id = test for update;
  if not found or release.cancelled_at is not null then return false; end if;
  if release.published_at is not null then return true; end if;
  if actor is null and release.scheduled_at > clock_timestamp() then return false; end if;
  if release.simultaneous and (
    exists(select 1 from assessment.test_attempts where test_id = test and status = 'in_progress')
    or exists(select 1 from assessment.tests where id=test and (configuration->>'endsAt')::timestamptz > clock_timestamp())
  ) then return false; end if;
  update assessment.result_publications set published_at = clock_timestamp(), published_by = actor where test_id = test;
  insert into assessment.email_jobs(invitation_id,kind,recipient,dedupe,context)
    select i.id,'results',i.email,'results:' || a.id,jsonb_build_object('title',a.configuration_snapshot->>'title')
    from assessment.test_attempts a join assessment.test_invitations i on i.id = a.invitation_id
    where a.test_id = test and a.status <> 'in_progress' and release.notify on conflict(dedupe) do nothing;
  insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'results.published',test);
  insert into public.assessment_updates(test_id,event_type) values(test,'results.published');
  return true;
end $$;

create function public.assessment_maintenance() returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare a assessment.test_attempts; t uuid;
begin
  if not pg_try_advisory_xact_lock(291441) then return; end if;
  for a in select * from assessment.test_attempts
    where status = 'in_progress' and (expires_at <= clock_timestamp() or (connected and last_activity < clock_timestamp() - interval '45 seconds'))
    order by expires_at limit 500 for update skip locked loop
    if a.expires_at <= clock_timestamp() then perform assessment.finalize(a,clock_timestamp());
    elsif a.connected then
      update assessment.test_attempts set connected = false where id = a.id;
      perform assessment.log_activity(a,'attempt.disconnected');
    end if;
  end loop;
  for t in select test_id from assessment.result_publications
    where published_at is null and cancelled_at is null and scheduled_at <= clock_timestamp() loop
    perform assessment.publish_result(t);
  end loop;
  with expired as (
    update assessment.test_invitations i set status = 'expired' from assessment.tests t
      where t.id = i.test_id and t.status = 'published' and (t.configuration->>'endsAt')::timestamptz <= clock_timestamp()
        and i.status in ('pending','sent','delivered','opened','accepted') returning i.test_id
  ) insert into public.assessment_updates(test_id,event_type)
    select distinct test_id,'invitation.expired' from expired;
  delete from assessment.email_jobs j using assessment.test_invitations i
    where i.id=j.invitation_id and i.status in ('revoked','expired') and j.kind in ('invitation','resend','reminder')
      and j.sent_at is null and (j.leased_until is null or j.leased_until <= clock_timestamp());
  delete from assessment.login_limits where bucket < clock_timestamp() - interval '2 days';
  delete from public.assessment_updates where created_at < clock_timestamp() - interval '2 days';
end $$;
revoke all on function public.assessment_maintenance() from public, anon, authenticated;
grant execute on function public.assessment_maintenance() to service_role;

create function public.assessment_signin(target text, source text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare n integer; m integer; window_start timestamptz := date_trunc('hour',clock_timestamp());
begin
  insert into assessment.login_limits values('source:' || source,window_start,1) on conflict(scope,bucket)
    do update set requests = assessment.login_limits.requests + 1 returning requests into n;
  if n > 60 then return; end if;
  insert into assessment.login_limits values('email:' || target,window_start,1) on conflict(scope,bucket)
    do update set requests = assessment.login_limits.requests + 1 returning requests into m;
  if m > 5 then return; end if;
  if exists(select 1 from assessment.profiles where email=target and role='admin' and enabled) or exists (
    select 1 from assessment.test_invitations i join assessment.tests t on i.test_id=t.id
    where i.email=target and i.revoked_at is null
      and (t.status='published' or (t.status='archived' and i.status='completed'))
  ) then
    insert into assessment.email_jobs(kind,recipient,dedupe)
      values('signin',target,'signin:' || target || ':' || floor(extract(epoch from clock_timestamp())/60))
      on conflict(dedupe) do nothing;
  end if;
end $$;

create function public.assessment_identity(actor uuid, verified_email text) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare person assessment.profiles; invite assessment.test_invitations; accepted_count integer;
begin
  select * into person from assessment.profiles where id=actor and email=verified_email and enabled;
  if not found then
    select i.* into invite from assessment.test_invitations i join assessment.tests t on t.id=i.test_id
      where i.email=verified_email and i.revoked_at is null and t.status='published' order by i.invited_at limit 1;
    if not found then return null; end if;
    insert into assessment.profiles(id,email,full_name,role,employee_id,department,designation)
      values(actor,verified_email,invite.full_name,'candidate',invite.employee_id,invite.department,invite.designation)
      on conflict do nothing;
    select * into person from assessment.profiles where id=actor and email=verified_email and enabled;
    if not found then return null; end if;
  end if;
  if person.role = 'candidate' then
    with accepted as (
      update assessment.test_invitations i set candidate_id=actor, accepted_at=clock_timestamp(),
        status=case when i.status='expired' then i.status else 'accepted' end
      from assessment.tests t
      where t.id=i.test_id and t.status='published' and i.email=verified_email and i.revoked_at is null and i.accepted_at is null
      returning i.test_id
    ) insert into public.assessment_updates(test_id,event_type) select test_id,'invitation.accepted' from accepted;
    get diagnostics accepted_count = row_count;
    if accepted_count > 0 then insert into assessment.candidate_activity(candidate_id,event_type) values(actor,'invitation.accepted'); end if;
  end if;
  return to_jsonb(person) - 'enabled';
end $$;

create function public.assessment_record_login(actor uuid) returns void
language sql security definer set search_path = pg_catalog
as $$
  insert into assessment.audit_logs(actor_id,action) values(actor,'auth.login');
  insert into assessment.candidate_activity(candidate_id,event_type)
    select id,'auth.login' from assessment.profiles where id=actor and role='candidate';
$$;

create function public.assessment_jobs(batch_size integer) returns setof assessment.email_jobs
language sql security definer set search_path = pg_catalog as $$
  update assessment.email_jobs set leased_until=clock_timestamp()+interval '2 minutes', attempts=attempts+1
  where id in (
    select j.id from assessment.email_jobs j where j.sent_at is null and j.attempts < 12
      and j.available_at <= clock_timestamp() and (j.leased_until is null or j.leased_until <= clock_timestamp())
      and not exists(select 1 from assessment.test_invitations i where i.id=j.invitation_id
        and i.status in ('revoked','expired') and j.kind in ('invitation','resend','reminder'))
    order by j.available_at limit greatest(1,least(100,batch_size)) for update skip locked
  ) returning *
$$;

create function public.assessment_job_status(job uuid, lease integer, delivery text, failure text, saved_context jsonb default null)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  if saved_context is not null then
    update assessment.email_jobs set context=saved_context where id=job and attempts=lease and sent_at is null;
  elsif delivery is not null then
    update assessment.email_jobs set sent_at=clock_timestamp(), leased_until=null, provider_id=delivery, context=context-'sealedLink', last_error=null
      where id=job and attempts=lease and sent_at is null;
    if found then
      update assessment.test_invitations set status='sent' where status='pending' and id=(
        select invitation_id from assessment.email_jobs where id=job and kind in ('invitation','resend'));
    end if;
  else
    update assessment.email_jobs set leased_until=null,
      available_at=clock_timestamp()+make_interval(mins=>least(60, power(2, attempts)::integer)),
      last_error=left(failure,200)
      where id=job and attempts=lease and sent_at is null;
  end if;
  return found;
end $$;

revoke execute on function public.assessment_signin(text,text), public.assessment_identity(uuid,text),
  public.assessment_record_login(uuid), public.assessment_jobs(integer),
  public.assessment_job_status(uuid,integer,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.assessment_signin(text,text), public.assessment_identity(uuid,text),
  public.assessment_record_login(uuid), public.assessment_jobs(integer),
  public.assessment_job_status(uuid,integer,text,text,jsonb) to service_role;
commit;
