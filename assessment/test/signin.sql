-- Rolls back. Checks link sign-in, browser takeover, and refusal of unknown or disabled accounts.
begin;
do $$
declare u uuid := gen_random_uuid(); t uuid := gen_random_uuid(); i uuid; d1 uuid := gen_random_uuid(); d2 uuid := gen_random_uuid();
  admin uuid := gen_random_uuid(); r jsonb; at uuid; mail text := u || '@signin.example.test';
begin
  insert into auth.users(id,email,email_confirmed_at) values(u,mail,now()),(admin,admin || '@signin.example.test',now());
  insert into assessment.profiles(id,email,full_name,role) values(admin,admin || '@signin.example.test','A','admin');
  insert into assessment.tests(id,status,created_by,configuration) values(t,'published',admin,jsonb_build_object('title','T','questionCount',2,
    'durationSeconds',1800,'questionSeconds',55,'passingMarks',0,'negativeMarking',false,'mode','one','randomization','questions_options',
    'startsAt',now()-interval '1 minute','endsAt',now()+interval '1 hour'));
  insert into assessment.questions(test_id,position,question) select t,n,jsonb_build_object('type','single','text','Q','marks',1,'negative',0,
    'options',jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'text','A','correct',true),jsonb_build_object('id',gen_random_uuid(),'text','B','correct',false)))
    from generate_series(0,1) n;
  insert into assessment.test_invitations(test_id,email,full_name) values(t,mail,'C') returning id into i;
  assert public.assessment_link_signin(mail,d1) is null, 'an unknown account must fall back to account creation';
  assert public.assessment_identity(u,mail) is not null;
  assert public.assessment_link_signin(mail,d1)->>'id' = u::text, 'returning candidate signs in';
  r := public.assessment_candidate(u,d1,'start',t,'{"acknowledged":true}'); at := (r->>'id')::uuid;
  assert at is not null, r::text;
  assert public.assessment_candidate(u,d2,'resume',at,'{}')->>'error' = 'SESSION_CONFLICT', 'another browser without signing in is refused';
  perform public.assessment_link_signin(mail,d2);
  assert public.assessment_candidate(u,d2,'resume',at,'{}')->>'status' = 'in_progress', 'the newest browser continues';
  assert public.assessment_candidate(u,d1,'questions',at,'{}')->>'error' = 'SESSION_CONFLICT', 'the old browser is refused';
  assert (select expires_at from assessment.test_attempts where id=at) = (select started_at + interval '30 minutes' from assessment.test_attempts where id=at), 'takeover must not move the deadline';
  update assessment.profiles set enabled=false where id=u;
  assert public.assessment_link_signin(mail,d1) is null, 'a disabled account is refused';
  assert public.assessment_link_signin(admin || '@signin.example.test',d1) is null, 'administrators cannot use a candidate link';
end $$;
rollback;
