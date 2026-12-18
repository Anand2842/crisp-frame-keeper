-- Store the hosted app origin and bearer secret in Vault as assessment_origin and assessment_cron_secret.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists assessment.email_dispatches (
  request_id bigint primary key,
  requested_at timestamptz not null default clock_timestamp()
);
alter table assessment.email_dispatches enable row level security;

select cron.schedule('assessment-maintenance', '10 seconds', $$select public.assessment_maintenance()$$);
select cron.schedule('assessment-camera-checks', '5 seconds', $$select assessment.expire_camera_checks()$$);
select cron.schedule('assessment-integrity-retention', '17 2 * * *', $$
  delete from assessment.candidate_activity where event_type like 'integrity.%' and created_at < now() - interval '30 days';
  delete from assessment.camera_checks c using assessment.test_invitations i, assessment.tests t
    where c.invitation_id=i.id and i.test_id=t.id and (t.configuration->>'endsAt')::timestamptz < now() - interval '1 day';
$$);
select cron.schedule('assessment-email', '30 seconds', $$
  delete from assessment.email_dispatches where requested_at < now() - interval '1 day';
  insert into assessment.email_dispatches(request_id)
  select net.http_post(
    url := rtrim(origin.decrypted_secret, '/') || '/api/v1/jobs/process',
    headers := jsonb_build_object('Authorization','Bearer ' || secret.decrypted_secret),
    timeout_milliseconds := 60000
  )
  from vault.decrypted_secrets origin cross join vault.decrypted_secrets secret
  where origin.name = 'assessment_origin' and secret.name = 'assessment_cron_secret'
  -- pg_net can reuse request IDs after a database restart.
  on conflict (request_id) do update set requested_at = excluded.requested_at;
$$);
