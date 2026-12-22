begin;
-- Invitation-link sign-in in one call. Returns null for an account that has not signed in before.
-- The browser that signed in last owns a running attempt; the previous browser gets SESSION_CONFLICT.
create or replace function public.assessment_link_signin(target_email text, device uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare person uuid; output jsonb;
begin
  select id into person from assessment.profiles where email=target_email and role='candidate' and enabled;
  if not found then return null; end if;
  output := public.assessment_identity(person,target_email);
  if output is null then return null; end if;
  perform public.assessment_record_login(person);
  update assessment.camera_checks c set device_id=device from assessment.test_attempts a
    where a.id=c.attempt_id and a.candidate_id=person and a.status='in_progress' and c.device_id<>device;
  update assessment.test_attempts set session_id=device
    where candidate_id=person and status='in_progress' and session_id<>device;
  return output;
end $$;
revoke execute on function public.assessment_link_signin(text,uuid) from public, anon, authenticated;
grant execute on function public.assessment_link_signin(text,uuid) to service_role;

-- The admin lists look up each invitation's latest email.
create index if not exists email_jobs_invitation_id_idx on assessment.email_jobs(invitation_id, available_at desc);
commit;
