begin;
create or replace function public.assessment_admin(actor uuid, action text, target uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  t assessment.tests; a assessment.test_attempts; i assessment.test_invitations; q jsonb; item jsonb;
  p assessment.result_publications; output jsonb; created uuid; total numeric; points numeric;
begin
  if not exists(select 1 from assessment.profiles where id=actor and enabled and role='admin')
    then return '{"error":"FORBIDDEN"}'; end if;
  if action='overview' then
    return jsonb_build_object(
      'tests',(select count(*) from assessment.tests),
      'activeTests',(select count(*) from assessment.tests where status='published'
        and statement_timestamp() >= (configuration->>'startsAt')::timestamptz
        and statement_timestamp() < (configuration->>'endsAt')::timestamptz),
      'candidates',(select count(distinct email) from assessment.test_invitations where revoked_at is null),
      'pendingInvitations',(select count(*) from assessment.test_invitations
        where accepted_at is null and status in ('pending','sent','delivered','opened')),
      'activeAttempts',(select count(*) from assessment.test_attempts where status='in_progress' and expires_at > statement_timestamp()));
  end if;
  if action='tests' then
    return (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id),'[]') from (
      select t1.*, (select count(*) from assessment.questions where test_id=t1.id) as question_count,
        (select count(*) from assessment.test_invitations where test_id=t1.id and revoked_at is null) as invited_count,
        (select count(*) from assessment.test_attempts where test_id=t1.id and status='in_progress') as active_count,
        (select count(*) from assessment.test_attempts where test_id=t1.id and status<>'in_progress') as completed_count,
        to_jsonb(r) as publication
      from assessment.tests t1 left join assessment.result_publications r on r.test_id=t1.id
      order by t1.created_at desc,t1.id limit 200 offset coalesce((payload->>'offset')::int,0)) x);
  end if;
  if action='audit' then
    return (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc),'[]') from
      (select * from assessment.audit_logs order by created_at desc limit 200 offset coalesce((payload->>'offset')::int,0)) x);
  end if;
  if action='administrators' then
    return (select coalesce(jsonb_agg(to_jsonb(x) order by x.email),'[]') from assessment.profiles x where role='admin');
  end if;
  if action='administrator' then
    if target=actor then return '{"error":"CONFLICT"}'; end if;
    perform pg_advisory_xact_lock(291440);
    if not exists(select 1 from assessment.profiles where id=actor and enabled and role='admin')
      then return '{"error":"FORBIDDEN"}'; end if;
    select jsonb_build_object('id',u.id,'email',lower(u.email)) into item from auth.users u
      where u.id=target and u.email_confirmed_at is not null;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
    insert into assessment.profiles(id,email,full_name,role,enabled)
      values(target,item->>'email',coalesce(payload->>'name',item->>'email'),'admin',(payload->>'enabled')::boolean)
      on conflict(id) do update set enabled=excluded.enabled where assessment.profiles.role='admin';
    if not found then return '{"error":"CONFLICT"}'; end if;
    insert into assessment.audit_logs(actor_id,action,entity_id,metadata) values(actor,'administrator.updated',target,payload);
    return '{"ok":true}';
  end if;
  if action='bank' then
    return (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id),'[]')
      from (select * from assessment.questions where test_id is null order by created_at desc,id
        limit 200 offset coalesce((payload->>'offset')::int,0)) x);
  end if;
  if action='bank_save' or action='bank_delete' then
    if action='bank_delete' then
      delete from assessment.questions where id=target and test_id is null returning id into created;
    elsif target is null then
      insert into assessment.questions(question) values(payload) returning id into created;
    else
      update assessment.questions set question=payload where id=target and test_id is null returning id into created;
    end if;
    if created is null then return '{"error":"NOT_FOUND"}'; end if;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,action,created);
    return jsonb_build_object('id',created);
  end if;
  if action='create' then
    insert into assessment.tests(configuration,created_by) values(payload,actor) returning id into created;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'test.created',created);
    return jsonb_build_object('id',created);
  end if;
  if action='integrity_review' then
    select * into a from assessment.test_attempts where id=target for update;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
    if a.status='in_progress' or (a.configuration_snapshot->>'requireCamera') is distinct from 'true'
      then return '{"error":"CONFLICT"}'; end if;
    if a.integrity_reviewed_at is null then
      update assessment.test_attempts set integrity_reviewed_at=clock_timestamp() where id=a.id;
      insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'integrity.reviewed',a.id);
      insert into public.assessment_updates(test_id,attempt_id,event_type) values(a.test_id,a.id,'integrity.reviewed');
    end if;
    return '{"ok":true}';
  end if;
  if action in ('attempt','answers','activity') then
    select * into a from assessment.test_attempts where id=target;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
    select * into i from assessment.test_invitations where id=a.invitation_id;
    if action='activity' then
      return (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc),'[]') from
        (select * from assessment.candidate_activity where attempt_id=a.id
          and (not coalesce((payload->>'integrity')::boolean,false) or event_type like 'integrity.%')
          order by created_at desc,id desc limit 200
          offset coalesce((payload->>'offset')::int,0)) x);
    end if;
    select coalesce(jsonb_object_agg(x.question_id,jsonb_build_object('value',x.answer,'updatedAt',x.updated_at)),'{}') into output
      from assessment.candidate_answers x where x.attempt_id=a.id;
    if action='answers' then return output; end if;
    return jsonb_build_object('id',a.id,'candidate',i.full_name,'status',a.status,'connected',a.connected,
      'startedAt',a.started_at,'expiresAt',a.expires_at,'lastActivity',a.last_activity,'serverTime',clock_timestamp(),
      'accommodatedAt',i.camera_waived_at,'reviewedAt',a.integrity_reviewed_at,
      'currentQuestion',a.current_question,'questions',assessment.safe_questions(a.question_order),'answers',output);
  end if;
  if action='camera_accommodation' then
    select * into i from assessment.test_invitations where id=target for update;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
    if i.camera_waived_at is not null then return '{"ok":true}'; end if;
    if i.status in ('revoked','completed','expired') or not exists(select 1 from assessment.tests
      where id=i.test_id and status='published' and configuration->>'requireCamera'='true'
        and (configuration->>'endsAt')::timestamptz > clock_timestamp())
      or exists(select 1 from assessment.test_attempts where invitation_id=i.id and expires_at <= clock_timestamp())
      then return '{"error":"CONFLICT"}'; end if;
    if coalesce(length(btrim(payload->>'reason')),0) not between 1 and 200 then return '{"error":"INVALID"}'; end if;
    update assessment.test_invitations set camera_waived_at=clock_timestamp() where id=i.id;
    insert into assessment.audit_logs(actor_id,action,entity_id,metadata)
      values(actor,'integrity.camera_accommodation',i.id,jsonb_build_object('reason',btrim(payload->>'reason')));
    insert into public.assessment_updates(test_id,event_type) values(i.test_id,'integrity.camera_accommodation');
    return '{"ok":true}';
  end if;
  if action in ('revoke','resend','remind') then
    select * into i from assessment.test_invitations where id=target for update;
    if not found then return '{"error":"NOT_FOUND"}'; end if;
    if i.revoked_at is not null or i.status in ('started','completed','expired') then return '{"error":"CONFLICT"}'; end if;
    if action='revoke' then
      update assessment.test_invitations set revoked_at=clock_timestamp(),status='revoked' where id=i.id;
      delete from assessment.email_jobs where invitation_id=i.id and sent_at is null and leased_until is null;
    else
      if not exists(select 1 from assessment.tests where id=i.test_id and status='published')
        then return '{"error":"UNAVAILABLE"}'; end if;
      insert into assessment.email_jobs(invitation_id,kind,recipient,dedupe,context)
        select i.id,case when action='remind' then 'reminder' else 'resend' end,i.email,
          action || ':' || i.id || ':' || floor(extract(epoch from clock_timestamp())/60),
          jsonb_build_object('title',configuration->>'title')
        from assessment.tests where id=i.test_id on conflict(dedupe) do nothing;
    end if;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'invitation.' || action,i.id);
    insert into public.assessment_updates(test_id,event_type) values(i.test_id,'invitation.' || action);
    return '{"ok":true}';
  end if;

  if action in ('test','questions','live','invitations','results') then
    select * into t from assessment.tests where id=target;
  else
    select * into t from assessment.tests where id=target for update;
  end if;
  if not found then return '{"error":"NOT_FOUND"}'; end if;
  if action='test' or action='questions' then
    select coalesce(jsonb_agg(question || jsonb_build_object('id',id) order by position,id),'[]') into output
      from assessment.questions where test_id=t.id;
    if action='questions' then return output; end if;
    select * into p from assessment.result_publications where test_id=t.id;
    return to_jsonb(t) || jsonb_build_object('questions',output,'publication',case when p.test_id is not null then to_jsonb(p) end);
  end if;
  if action='duplicate' then
    insert into assessment.tests(configuration,created_by)
      values(jsonb_set(t.configuration,'{title}',to_jsonb((t.configuration->>'title') || ' (copy)')),actor) returning id into created;
    insert into assessment.questions(test_id,position,question)
      select created,position,question from assessment.questions where test_id=t.id;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'test.duplicated',created);
    return jsonb_build_object('id',created);
  end if;
  if action in ('update','delete','publish','question_add','question_replace','question_delete','question_import','question_reorder') then
    if action='publish' and t.status='published' then return jsonb_build_object('id',t.id); end if;
    if t.status <> 'draft' then return '{"error":"CONFLICT"}'; end if;
    if action='delete' then
      if exists(select 1 from assessment.test_invitations where test_id=t.id) then return '{"error":"CONFLICT"}'; end if;
      delete from assessment.tests where id=t.id;
    elsif action='update' then
      if (payload->>'revision')::int is distinct from t.revision then return '{"error":"STALE"}'; end if;
      update assessment.tests set configuration=payload->'configuration',revision=revision+1 where id=t.id;
    elsif action='publish' then
      select count(*),coalesce(sum((question->>'marks')::numeric),0) into total,points
        from assessment.questions where test_id=t.id;
      if total <> (t.configuration->>'questionCount')::int or points < (t.configuration->>'passingMarks')::numeric
        or (t.configuration->>'endsAt')::timestamptz <= clock_timestamp() then return '{"error":"INCOMPLETE"}'; end if;
      update assessment.tests set status='published', revision=revision+1,
        configuration=configuration || jsonb_build_object('totalMarks',points) where id=t.id;
      if t.configuration->>'resultAt' is not null then
        insert into assessment.result_publications(test_id,scheduled_at,timezone,simultaneous,notify,review)
          values(t.id,(t.configuration->>'resultAt')::timestamptz,t.configuration->>'timezone',
            (t.configuration->>'simultaneous')::boolean,(t.configuration->>'notify')::boolean,(t.configuration->>'review')::boolean);
      end if;
    elsif action='question_add' or action='question_import' then
      for q in select * from jsonb_array_elements(case when action='question_add' then jsonb_build_array(payload) else payload end)
      loop
        insert into assessment.questions(test_id,position,question)
          values(t.id,coalesce((select max(position)+1 from assessment.questions where test_id=t.id),0),q)
          returning id into created;
      end loop;
    elsif action='question_reorder' then
      if (select count(*) from assessment.questions where test_id=t.id) <> jsonb_array_length(payload->'ids')
        or (select count(distinct x) from jsonb_array_elements_text(payload->'ids') x) <> jsonb_array_length(payload->'ids')
        or exists (select 1 from jsonb_array_elements_text(payload->'ids') x
          where not exists (select 1 from assessment.questions where test_id=t.id and id=x::uuid))
        then return '{"error":"STALE"}'; end if;
      update assessment.questions qs set position=ordered.n - 1
        from jsonb_array_elements_text(payload->'ids') with ordinality ordered(id,n)
        where qs.test_id=t.id and qs.id=ordered.id::uuid;
    elsif action='question_replace' then
      update assessment.questions set question=payload->'question',position=(payload->>'position')::int
        where test_id=t.id and id=(payload->>'id')::uuid returning id into created;
      if not found then return '{"error":"NOT_FOUND"}'; end if;
    else
      delete from assessment.questions where test_id=t.id and id=(payload->>'id')::uuid returning id into created;
      if not found then return '{"error":"NOT_FOUND"}'; end if;
    end if;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'test.' || action,t.id);
    return jsonb_build_object('id',coalesce(created,t.id));
  end if;
  if action='invite' then
    if t.status<>'published' or (t.configuration->>'endsAt')::timestamptz <= clock_timestamp()
      then return '{"error":"UNAVAILABLE"}'; end if;
    output := '[]';
    for item in select * from jsonb_array_elements(payload) loop
      insert into assessment.test_invitations(test_id,email,full_name,employee_id,department,designation)
        values(t.id,item->>'email',item->>'name',item->>'employeeId',item->>'department',item->>'designation')
        on conflict(test_id,email) do nothing returning * into i;
      if found then
        insert into assessment.email_jobs(invitation_id,kind,recipient,dedupe,context)
          values(i.id,'invitation',i.email,'invitation:' || i.id,jsonb_build_object('title',t.configuration->>'title'));
      end if;
      output := output || jsonb_build_array(jsonb_build_object('email',item->>'email','id',i.id,'queued',i.id is not null));
    end loop;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'invitations.created',t.id);
    insert into public.assessment_updates(test_id,event_type) values(t.id,'invitations.created');
    return output;
  end if;
  if action in ('live','invitations','results') then
    return (select coalesce(jsonb_agg(jsonb_build_object(
      'id',i1.id,'name',i1.full_name,'email',i1.email,'employeeId',i1.employee_id,'department',i1.department,
      'status',i1.status,'acceptedAt',i1.accepted_at,'attemptId',a1.id,'attemptStatus',a1.status,'connected',a1.connected,
      'startedAt',a1.started_at,'expiresAt',a1.expires_at,'lastActivity',a1.last_activity,'submittedAt',a1.submitted_at,
      'currentQuestion', (select n from jsonb_array_elements(a1.question_order) with ordinality qs(el,n)
        where el->>'id'=a1.current_question::text),
      'progress',(select count(*) from assessment.candidate_answers x where x.attempt_id=a1.id and x.answer not in ('null','[]')),
      'total',t.configuration->'questionCount','title',t.configuration->>'title','serverTime',clock_timestamp(),
      'camera',case when action='live' and t.configuration->>'requireCamera'='true' then case
        when i1.camera_waived_at is not null then 'accommodated'
        when i1.status in ('revoked','completed','expired') then 'ended'
        when a1.id is null then 'waiting'
        when a1.expires_at <= clock_timestamp() then 'ended'
        when assessment.camera_allowed(a1,clock_timestamp()) then 'live' else 'lost' end end,
      'integrity',case when action='live' and t.configuration->>'requireCamera'='true' and a1.id is not null then case
        when a1.integrity_reviewed_at is not null then 'reviewed'
        when exists(select 1 from assessment.candidate_activity where attempt_id=a1.id and event_type like 'integrity.%')
          then 'review' else 'clear' end end,
      'flags',case when action='results' and a1.id is not null then (select jsonb_build_object(
          'away',count(*) filter (where event_type in ('integrity.hidden','integrity.blur')
            or event_type='browser.visibility' and metadata->>'hidden'='true'),
          'fullscreen',count(*) filter (where event_type='integrity.fullscreen_exit'),
          'copy',count(*) filter (where event_type='integrity.copy'),
          'camera',count(*) filter (where event_type='integrity.camera_lost'),
          'decoy',(select count(*) from assessment.candidate_answers x join jsonb_array_elements(a1.question_order) el
            on el->>'id'=x.question_id::text where x.attempt_id=a1.id and el ? 'decoy' and x.answer @> jsonb_build_array(el->>'decoy')))
        from assessment.candidate_activity where attempt_id=a1.id) end,
      'result',case when action='results' then a1.result when action='live' and r.published_at is not null then a1.result-'review' end,
      'delivery',j.last_error
      ) order by i1.full_name,i1.id),'[]')
      from (select * from assessment.test_invitations where test_id=t.id order by full_name,id
        limit 500 offset coalesce((payload->>'offset')::int,0)) i1
      left join assessment.test_attempts a1 on a1.invitation_id=i1.id
      left join assessment.result_publications r on r.test_id=i1.test_id
      left join lateral (select last_error from assessment.email_jobs where invitation_id=i1.id order by available_at desc limit 1) j on true);
  end if;
  if action='schedule' or action='cancel_results' then
    select * into p from assessment.result_publications where test_id=t.id for update;
    if t.status<>'published' or p.published_at is not null then return '{"error":"CONFLICT"}'; end if;
    if action='cancel_results' then
      update assessment.result_publications set cancelled_at=clock_timestamp() where test_id=t.id;
    else
      if not exists(select 1 from pg_timezone_names where name=payload->>'timezone')
        or (payload->>'simultaneous')::boolean and (payload->>'at')::timestamptz < (t.configuration->>'endsAt')::timestamptz
        then return '{"error":"INVALID"}'; end if;
      insert into assessment.result_publications(test_id,scheduled_at,timezone,simultaneous,notify,review)
        values(t.id,(payload->>'at')::timestamptz,payload->>'timezone',(payload->>'simultaneous')::boolean,
          (payload->>'notify')::boolean,(payload->>'review')::boolean)
        on conflict(test_id) do update set scheduled_at=excluded.scheduled_at,timezone=excluded.timezone,
          simultaneous=excluded.simultaneous,notify=excluded.notify,review=excluded.review,cancelled_at=null;
    end if;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'results.' || action,t.id);
    return '{"ok":true}';
  end if;
  if action='publish_results' then
    if not assessment.publish_result(t.id,actor) then return '{"error":"UNAVAILABLE"}'; end if;
    return '{"ok":true}';
  end if;
  if action='archive' then
    if t.status<>'published' or (t.configuration->>'endsAt')::timestamptz > clock_timestamp()
      or exists(select 1 from assessment.test_attempts where test_id=t.id and status='in_progress')
      then return '{"error":"CONFLICT"}'; end if;
    update assessment.tests set status='archived' where id=t.id;
    insert into assessment.audit_logs(actor_id,action,entity_id) values(actor,'test.archived',t.id);
    return '{"ok":true}';
  end if;
  return '{"error":"NOT_FOUND"}';
end $$;
revoke execute on function public.assessment_admin(uuid,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.assessment_admin(uuid,text,uuid,jsonb) to service_role;
commit;
