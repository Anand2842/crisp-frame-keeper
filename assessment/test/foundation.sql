\set ON_ERROR_STOP on
begin;

insert into auth.users(id,email,email_confirmed_at) values
  ('0eba10e0-7561-4dda-94fa-1428f9cbfe04','foundation-admin@example.test',now()),
  ('4aba4b0e-8d17-4c73-ba68-0adabc1eb47c','foundation-candidate@example.test',now());
insert into assessment.profiles(id,email,full_name,role)
  values('0eba10e0-7561-4dda-94fa-1428f9cbfe04','foundation-admin@example.test','Test administrator','admin');

set local role service_role;
do $$
begin
  if public.assessment_identity('4aba4b0e-8d17-4c73-ba68-0adabc1eb47c','foundation-candidate@example.test') is not null
    then raise exception 'Uninvited identities must be rejected'; end if;
  if public.assessment_identity('0eba10e0-7561-4dda-94fa-1428f9cbfe04','other@example.test') is not null
    then raise exception 'Identity must match verified email'; end if;
  if public.assessment_identity('0eba10e0-7561-4dda-94fa-1428f9cbfe04','foundation-admin@example.test')->>'role' <> 'admin'
    then raise exception 'Preapproved administrator must be recognized'; end if;
  perform public.assessment_signin('foundation-candidate@example.test','foundation-test');
  perform public.assessment_signin('foundation-admin@example.test','foundation-test');
  perform public.assessment_signin('foundation-admin@example.test','foundation-test');
end $$;
reset role;

do $$
begin
  if (select count(*) from assessment.email_jobs where recipient='foundation-admin@example.test') <> 1
    then raise exception 'Sign-in jobs must be deduplicated'; end if;
  if exists(select 1 from assessment.email_jobs where recipient='foundation-candidate@example.test')
    then raise exception 'Uninvited email must never receive a link'; end if;
end $$;

do $$
declare archived uuid; closed uuid; expired_invite uuid; revoked_invite uuid;
begin
  insert into assessment.tests(configuration,status,created_by)
    values('{}','archived','0eba10e0-7561-4dda-94fa-1428f9cbfe04') returning id into archived;
  insert into assessment.test_invitations(test_id,email,full_name,status) values
    (archived,'foundation-finished@example.test','Finished candidate','completed'),
    (archived,'foundation-absent@example.test','Absent candidate','expired');
  perform public.assessment_signin('foundation-finished@example.test','foundation-test');
  perform public.assessment_signin('foundation-absent@example.test','foundation-test');
  if not exists(select 1 from assessment.email_jobs where recipient='foundation-finished@example.test' and kind='signin')
    then raise exception 'Completed candidates must be able to sign in after archive'; end if;
  if exists(select 1 from assessment.email_jobs where recipient='foundation-absent@example.test')
    then raise exception 'An unused archived invitation must not grant sign-in'; end if;

  insert into assessment.tests(configuration,status,created_by)
    values(jsonb_build_object('endsAt',now()-interval '1 minute'),'published','0eba10e0-7561-4dda-94fa-1428f9cbfe04') returning id into closed;
  insert into assessment.test_invitations(test_id,email,full_name)
    values(closed,'foundation-expiring@example.test','Unstarted candidate') returning id into expired_invite;
  insert into assessment.test_invitations(test_id,email,full_name,status,revoked_at)
    values(closed,'foundation-revoked@example.test','Revoked candidate','revoked',now()) returning id into revoked_invite;
  insert into assessment.email_jobs(invitation_id,kind,recipient,dedupe,available_at,leased_until,attempts) values
    (expired_invite,'invitation','foundation-expiring@example.test','foundation-expiring',now()+interval '1 minute',null,0),
    (revoked_invite,'resend','foundation-revoked@example.test','foundation-revoked','-infinity',now()-interval '1 second',1);
  if exists(select 1 from public.assessment_jobs(100) where invitation_id=revoked_invite)
    then raise exception 'Worker must not reclaim a revoked invitation'; end if;

  perform pg_advisory_xact_lock(291441);
  perform public.assessment_maintenance();
  if (select status from assessment.test_invitations where id=expired_invite) <> 'expired'
    then raise exception 'Unstarted invitation must expire when its test closes'; end if;
  if not exists(select 1 from public.assessment_updates where test_id=closed and event_type='invitation.expired')
    then raise exception 'Expired invitations must refresh live monitoring'; end if;
  if exists(select 1 from assessment.email_jobs where invitation_id in (expired_invite,revoked_invite))
    then raise exception 'Maintenance must remove unsent mail for inactive invitations'; end if;
end $$;

insert into public.assessment_updates(test_id,event_type) values(gen_random_uuid(),'foundation.test');
set local role authenticated;
set local request.jwt.claim.sub = '4aba4b0e-8d17-4c73-ba68-0adabc1eb47c';
do $$
begin
  if exists(select 1 from public.assessment_updates where event_type='foundation.test')
    then raise exception 'Candidate can read administrator realtime events'; end if;
  begin
    perform public.assessment_admin('0eba10e0-7561-4dda-94fa-1428f9cbfe04','tests',null,'{}');
    raise exception 'Direct execution of admin RPC is exposed';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from assessment.questions;
    raise exception 'Browser roles can read protected questions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.assessment_camera('4aba4b0e-8d17-4c73-ba68-0adabc1eb47c',gen_random_uuid(),gen_random_uuid(),'update',now(),true);
    raise exception 'A browser role can claim server camera verification';
  exception when insufficient_privilege then null;
  end;
end $$;

set local request.jwt.claim.sub = '0eba10e0-7561-4dda-94fa-1428f9cbfe04';
do $$
begin
  if not exists(select 1 from public.assessment_updates where event_type='foundation.test')
    then raise exception 'Admin cannot read realtime updates'; end if;
end $$;
rollback;
