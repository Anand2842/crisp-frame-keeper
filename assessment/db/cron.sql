-- Store the hosted app origin and bearer secret in Vault as assessment_origin and assessment_cron_secret.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('assessment-maintenance', '10 seconds', $$select public.assessment_maintenance()$$);
select cron.schedule('assessment-email', '30 seconds', $$
  select net.http_post(
    url := rtrim(origin.decrypted_secret, '/') || '/api/v1/jobs/process',
    headers := jsonb_build_object('Authorization','Bearer ' || secret.decrypted_secret),
    timeout_milliseconds := 60000
  )
  from vault.decrypted_secrets origin cross join vault.decrypted_secrets secret
  where origin.name = 'assessment_origin' and secret.name = 'assessment_cron_secret';
$$);
