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
end $$;

set local request.jwt.claim.sub = '0eba10e0-7561-4dda-94fa-1428f9cbfe04';
do $$
begin
  if not exists(select 1 from public.assessment_updates where event_type='foundation.test')
    then raise exception 'Admin cannot read realtime updates'; end if;
end $$;
rollback;
