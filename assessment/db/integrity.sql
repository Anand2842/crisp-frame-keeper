begin;
alter table assessment.test_invitations add column if not exists camera_waived_at timestamptz;
alter table assessment.test_attempts add column if not exists integrity_reviewed_at timestamptz;

create table if not exists assessment.camera_checks (
  invitation_id uuid not null references assessment.test_invitations(id),
  device_id uuid not null,
  attempt_id uuid unique not null default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  observed_at timestamptz,
  verified_until timestamptz,
  primary key(invitation_id, device_id)
);
alter table assessment.camera_checks enable row level security;
revoke all on assessment.camera_checks from public, anon, authenticated;

create or replace function assessment.camera_allowed(a assessment.test_attempts, at_time timestamptz) returns boolean
language sql set search_path = pg_catalog as $$
  select (a.configuration_snapshot->>'requireCamera') is distinct from 'true'
    or exists(select 1 from assessment.test_invitations where id=a.invitation_id and camera_waived_at is not null)
    or exists(select 1 from assessment.camera_checks c where c.attempt_id=a.id and c.device_id=a.session_id
      and c.verified_until > at_time)
$$;

create or replace function public.assessment_camera(actor uuid, device uuid, target uuid, action text,
  observed timestamptz default null, live boolean default false) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  t assessment.tests; i assessment.test_invitations; a assessment.test_attempts; c assessment.camera_checks;
  checked_at timestamptz; deadline timestamptz; previous_until timestamptz;
begin
  if not exists(select 1 from assessment.profiles where id=actor and enabled and role='candidate')
    then return '{"error":"FORBIDDEN"}'; end if;
  select * into i from assessment.test_invitations where test_id=target and candidate_id=actor and revoked_at is null;
  if not found then return '{"error":"NOT_FOUND"}'; end if;
  select * into t from assessment.tests where id=target and status='published' and configuration->>'requireCamera'='true';
  if not found then return '{"error":"CAMERA_UNAVAILABLE"}'; end if;
  select * into a from assessment.test_attempts where invitation_id=i.id;
  checked_at := clock_timestamp();
  deadline := coalesce(a.expires_at,(t.configuration->>'endsAt')::timestamptz);
  if checked_at >= deadline or a.status <> 'in_progress' then return '{"error":"CLOSED"}'; end if;
  if a.id is not null and a.session_id <> device then return '{"error":"SESSION_CONFLICT"}'; end if;
  if i.camera_waived_at is not null then return '{"state":"accommodated"}'; end if;
  if checked_at < (t.configuration->>'startsAt')::timestamptz then return '{"state":"waiting"}'; end if;

  if action='join' then
    insert into assessment.camera_checks(invitation_id,device_id,attempt_id) values(i.id,device,coalesce(a.id,gen_random_uuid()))
      on conflict do nothing;
  end if;
  if action in ('update','stop') then
    select * into c from assessment.camera_checks where invitation_id=i.id and device_id=device for update;
    checked_at := clock_timestamp();
    if action='stop' then observed := checked_at; live := false; end if;
    if c.attempt_id is not null and observed <= checked_at and observed > checked_at - interval '10 seconds'
      and observed > coalesce(c.observed_at,'-infinity') then
      previous_until := c.verified_until;
      c.verified_until := case when live and deadline > checked_at then least(observed + interval '10 seconds',deadline) end;
      update assessment.camera_checks set observed_at=observed, verified_until=c.verified_until
        where attempt_id=c.attempt_id;
      select * into a from assessment.test_attempts where id=c.attempt_id and status='in_progress';
      if found and not exists(select 1 from assessment.test_invitations where id=i.id and camera_waived_at is not null) then
        if previous_until is not null and (c.verified_until is null or previous_until <= checked_at) then
          perform assessment.log_activity(a,'integrity.camera_lost');
        end if;
        if c.verified_until is not null and (previous_until is null or previous_until <= checked_at) then
          perform assessment.log_activity(a,'integrity.camera_restored');
        end if;
      end if;
    end if;
    return case when c.verified_until > checked_at then jsonb_build_object('state','verified','leaseMs',
      floor(extract(epoch from c.verified_until - checked_at) * 1000)) else '{"state":"waiting"}'::jsonb end;
  end if;
  select * into c from assessment.camera_checks where invitation_id=i.id and device_id=device;
  return jsonb_build_object('state','waiting','attemptId',c.attempt_id,'observedAt',checked_at,'expiresAt',deadline);
end $$;
revoke execute on function public.assessment_camera(uuid,uuid,uuid,text,timestamptz,boolean) from public, anon, authenticated;
grant execute on function public.assessment_camera(uuid,uuid,uuid,text,timestamptz,boolean) to service_role;

create or replace function assessment.expire_camera_checks() returns void
language plpgsql set search_path = pg_catalog as $$
declare expired record; a assessment.test_attempts;
begin
  for expired in select attempt_id from assessment.camera_checks where verified_until <= clock_timestamp() for update skip locked loop
    update assessment.camera_checks set verified_until=null where attempt_id=expired.attempt_id;
    select a1.* into a from assessment.test_attempts a1 join assessment.test_invitations i on i.id=a1.invitation_id
      where a1.id=expired.attempt_id and a1.status='in_progress' and a1.expires_at>clock_timestamp() and i.camera_waived_at is null;
    if found then perform assessment.log_activity(a,'integrity.camera_lost'); end if;
  end loop;
end $$;
commit;
