begin;
create or replace function public.assessment_candidate(actor uuid, device uuid, action text, target uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  person assessment.profiles; a assessment.test_attempts; t assessment.tests; i assessment.test_invitations;
  p assessment.result_publications; saved assessment.candidate_answers; q jsonb; ordered jsonb;
  now_at timestamptz; incoming jsonb; version_number integer; evt text; requested_question uuid; reserved_id uuid;
begin
  select * into person from assessment.profiles where id=actor and role='candidate' and enabled;
  if not found then return '{"error":"FORBIDDEN"}'; end if;
  if action = 'tests' then
    return (select coalesce(jsonb_agg(jsonb_build_object('id', ts.id, 'status', inv.status, 'test', ts.configuration,
      'attempt',att.id,'attemptStatus',att.status,'published',pub.published_at)), '[]')
      from assessment.test_invitations inv join assessment.tests ts on ts.id=inv.test_id
      left join assessment.test_attempts att on att.invitation_id=inv.id
      left join assessment.result_publications pub on pub.test_id=ts.id
      where inv.candidate_id=actor and inv.revoked_at is null and ts.status <> 'draft');
  end if;
  if action = 'instructions' or action = 'start' then
    select * into t from assessment.tests where id=target and status <> 'draft' for share;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
    select * into i from assessment.test_invitations where test_id=target and candidate_id=actor and revoked_at is null for update;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
    if action = 'instructions' then return t.configuration; end if;
    -- Finalization already holds the attempt lock when it updates the invitation.
    select * into a from assessment.test_attempts where invitation_id=i.id;
    if found then
      if a.status='in_progress' and a.session_id<>device then return '{"error":"SESSION_CONFLICT"}'; end if;
      return jsonb_build_object('id',a.id);
    end if;
    now_at := clock_timestamp();
    if t.status <> 'published' or now_at < (t.configuration->>'startsAt')::timestamptz
        or now_at >= (t.configuration->>'endsAt')::timestamptz
        or not coalesce((payload->>'acknowledged')::boolean,false) then return '{"error":"UNAVAILABLE"}'; end if;
    if t.configuration->>'requireCamera'='true' and i.camera_waived_at is null then
      select attempt_id into reserved_id from assessment.camera_checks
        where invitation_id=i.id and device_id=device and verified_until > clock_timestamp() for update;
      if not found then return '{"error":"CAMERA_REQUIRED"}'; end if;
    end if;
    select jsonb_agg(
      question || jsonb_build_object('id', qq.id, 'options', case when t.configuration->>'randomization'='questions_options'
        then (select coalesce(jsonb_agg(o order by random()),'[]') from jsonb_array_elements(question->'options') o)
        else question->'options' end)
      -- Anti-scan: a random wrong option shown in faint decoy text; answers that follow it are flagged.
      || case when t.configuration->>'scanShield'='true' then coalesce((select jsonb_build_object('decoy', o->>'id')
        from jsonb_array_elements(question->'options') o where not coalesce((o->>'correct')::boolean,false)
        order by random() limit 1), '{}'::jsonb) else '{}'::jsonb end
      order by case when t.configuration->>'randomization' <> 'fixed' then random() else position end, qq.id)
      into ordered from assessment.questions qq where qq.test_id=t.id;
    if ordered is null then return '{"error":"UNAVAILABLE"}'; end if;
    insert into assessment.test_attempts(id,test_id,candidate_id,invitation_id,started_at,expires_at,configuration_snapshot,
      question_order,session_id,current_question,last_activity,question_started_at)
      values(coalesce(reserved_id,gen_random_uuid()),t.id,actor,i.id,now_at, least(now_at + make_interval(secs => (t.configuration->>'durationSeconds')::int),
        (t.configuration->>'endsAt')::timestamptz),t.configuration,ordered,device,(ordered->0->>'id')::uuid,now_at,now_at)
      returning * into a;
    update assessment.test_invitations set status='started' where id=i.id;
    perform assessment.log_activity(a,'attempt.started');
    return jsonb_build_object('id',a.id);
  end if;
  select * into a from assessment.test_attempts where id=target and candidate_id=actor for update;
  if not found then return '{"error":"NOT_FOUND"}'; end if;
  now_at := clock_timestamp();
  if a.status='in_progress' and a.expires_at <= now_at then a := assessment.finalize(a,now_at); end if;
  a := assessment.pace(a,now_at);
  if action='result' then
    select * into p from assessment.result_publications where test_id=a.test_id and published_at is not null;
    if not found or a.result is null then return '{"error":"NOT_FOUND"}'; end if;
    return (a.result - 'review') || jsonb_build_object('title',a.configuration_snapshot->>'title','candidate',person.full_name,
      'publishedAt',p.published_at) || case when p.review then jsonb_build_object('review',a.result->'review',
      'questions', assessment.safe_questions(a.question_order)) else '{}'::jsonb end;
  end if;
  if a.status='in_progress' and a.session_id<>device then return '{"error":"SESSION_CONFLICT"}'; end if;
  if action='resume' or action='questions' then
    if action='questions' then
      if a.status<>'in_progress' then return '{"error":"CLOSED"}'; end if;
      if not assessment.camera_allowed(a,now_at) then return '{"error":"CAMERA_REQUIRED"}'; end if;
      -- Timed questions: only the current question leaves the server.
      if coalesce((a.configuration_snapshot->>'questionSeconds')::int,0) > 0 then
        return assessment.safe_questions((select coalesce(jsonb_agg(el),'[]') from jsonb_array_elements(a.question_order) el
          where el->>'id'=a.current_question::text));
      end if;
      return assessment.safe_questions(a.question_order);
    end if;
    return jsonb_build_object('id',a.id,'testId',a.test_id,'status',a.status,'startedAt',a.started_at,
      'expiresAt',a.expires_at,'submittedAt',a.submitted_at,'serverTime',now_at,'test',a.configuration_snapshot,
      'questionStartedAt',coalesce(a.question_started_at,a.started_at),
      'questionIndex',(select n-1 from jsonb_array_elements(a.question_order) with ordinality q(el,n) where el->>'id'=a.current_question::text),
      'currentQuestion',a.current_question,'answers',coalesce((select jsonb_object_agg(x.question_id,
        jsonb_build_object('value',x.answer,'version',x.version)) from assessment.candidate_answers x where x.attempt_id=a.id),'{}'));
  end if;
  if action='submit' then
    if a.status='in_progress' then
      perform assessment.log_activity(a,'submission.initiated');
      a := assessment.finalize(a,now_at);
    end if;
    return jsonb_build_object('id',a.id,'status',a.status,'submittedAt',a.submitted_at);
  end if;
  if a.status <> 'in_progress' then return '{"error":"CLOSED"}'; end if;
  if (action='answer' or payload->>'type' in ('question.viewed','question.advance')) and not assessment.camera_allowed(a,now_at)
    then return '{"error":"CAMERA_REQUIRED"}'; end if;
  requested_question := (payload->>'questionId')::uuid;
  if requested_question is not null then
    select elem into q from jsonb_array_elements(a.question_order) elem where elem->>'id'=requested_question::text;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
  end if;
  if not a.connected then perform assessment.log_activity(a,'attempt.reconnected'); end if;
  if action='activity' then
    evt := payload->>'type';
    if evt in ('integrity.hidden','integrity.fullscreen_exit','integrity.copy','integrity.blur') then
      if (a.configuration_snapshot->>'requireCamera') is distinct from 'true' then return '{"error":"INVALID"}'; end if;
    elsif evt not in ('question.viewed','question.advance','attempt.heartbeat','browser.visibility') or evt is null then return '{"error":"INVALID"}'; end if;
    if evt in ('question.viewed','question.advance','integrity.copy') and requested_question is null then return '{"error":"INVALID"}'; end if;
    if coalesce((a.configuration_snapshot->>'questionSeconds')::int,0) > 0 then
      -- Timed questions: candidates can only view the current question and only move forward.
      if evt='question.viewed' and requested_question is distinct from a.current_question then return '{"error":"QUESTION_CLOSED"}'; end if;
      if evt='question.advance' then
        if requested_question = a.current_question then
          select (el->>'id')::uuid into reserved_id from jsonb_array_elements(a.question_order) with ordinality q(el,n)
            where n = (select n2+1 from jsonb_array_elements(a.question_order) with ordinality q2(el2,n2) where el2->>'id'=a.current_question::text);
          if reserved_id is null then return '{"error":"INVALID"}'; end if;
          update assessment.test_attempts set current_question=reserved_id, question_started_at=now_at, last_activity=now_at, connected=true
            where id=a.id returning * into a;
          perform assessment.log_activity(a,'question.viewed',reserved_id);
        end if;
        return jsonb_build_object('serverTime',now_at,'currentQuestion',a.current_question,
          'questionStartedAt',coalesce(a.question_started_at,a.started_at),
          'questionIndex',(select n-1 from jsonb_array_elements(a.question_order) with ordinality q(el,n) where el->>'id'=a.current_question::text));
      end if;
    elsif evt='question.advance' then return '{"error":"INVALID"}'; end if;
    update assessment.test_attempts set last_activity=now_at, connected=true,
      current_question=case when evt='question.viewed' then requested_question else current_question end where id=a.id;
    if evt <> 'attempt.heartbeat' and (evt not like 'integrity.%' or not exists(
      select 1 from assessment.candidate_activity where attempt_id=a.id and event_type=evt and created_at > now_at - interval '2 seconds'
    )) then perform assessment.log_activity(a,evt,requested_question,
      case when evt='browser.visibility' then jsonb_build_object('hidden',payload->'hidden') else '{}'::jsonb end); end if;
    return jsonb_build_object('serverTime',now_at);
  end if;
  if action <> 'answer' or q is null then return '{"error":"INVALID"}'; end if;
  if coalesce((a.configuration_snapshot->>'questionSeconds')::int,0) > 0 and requested_question is distinct from a.current_question
    then return '{"error":"QUESTION_CLOSED"}'; end if;
  incoming := payload->'value';
  version_number := (payload->>'version')::int;
  if incoming is null or version_number is null or version_number < 1 then return '{"error":"INVALID"}'; end if;
  if incoming <> 'null'::jsonb then
    if q->>'type'='number' then
      if jsonb_typeof(incoming)<>'number' then return '{"error":"INVALID"}'; end if;
    else
      if jsonb_typeof(incoming)<>'array' then return '{"error":"INVALID"}'; end if;
      if (q->>'type'='single' and jsonb_array_length(incoming)>1)
        or (select count(distinct v) from jsonb_array_elements_text(incoming) v) <> jsonb_array_length(incoming)
        or exists(select 1 from jsonb_array_elements_text(incoming) v
          where not exists(select 1 from jsonb_array_elements(q->'options') o where o->>'id'=v))
        then return '{"error":"INVALID"}'; end if;
    end if;
  end if;
  select * into saved from assessment.candidate_answers x where x.attempt_id=a.id and x.question_id=requested_question;
  if found and version_number <= saved.version then
    if saved.version=version_number and saved.answer=incoming then
      return jsonb_build_object('version',saved.version,'savedAt',saved.updated_at);
    end if;
    return jsonb_build_object('error','STALE','version',saved.version,'value',saved.answer);
  end if;
  evt := case when found then 'answer.updated' else 'answer.saved' end;
  insert into assessment.candidate_answers as existing(attempt_id,question_id,answer,version,updated_at)
    values(a.id,requested_question,incoming,version_number,now_at)
    on conflict on constraint candidate_answers_pkey do update
      set answer=excluded.answer,version=excluded.version,updated_at=excluded.updated_at;
  update assessment.test_attempts set last_activity=now_at, connected=true where id=a.id;
  perform assessment.log_activity(a,evt,requested_question);
  return jsonb_build_object('version',version_number,'savedAt',now_at);
end $$;

create or replace function public.assessment_results(actor uuid) returns jsonb
language sql security definer set search_path = pg_catalog as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'title',a.configuration_snapshot->>'title','publishedAt',r.published_at)
    order by r.published_at desc),'[]')
  from assessment.test_attempts a join assessment.result_publications r on r.test_id=a.test_id
  join assessment.profiles p on p.id=a.candidate_id and p.enabled and p.role='candidate'
  where a.candidate_id=actor and a.result is not null and r.published_at is not null
$$;

revoke execute on function public.assessment_candidate(uuid,uuid,text,uuid,jsonb), public.assessment_results(uuid)
  from public, anon, authenticated;
grant execute on function public.assessment_candidate(uuid,uuid,text,uuid,jsonb), public.assessment_results(uuid)
  to service_role;
commit;
