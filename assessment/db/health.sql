\set ON_ERROR_STOP on

select j.jobname, j.active, max(r.end_time) filter (where r.status='succeeded') as last_success,
  count(*) filter (where r.status='failed' and r.start_time > now()-interval '1 hour') as recent_failures
from cron.job j left join cron.job_run_details r using (jobid)
where j.jobname in ('assessment-maintenance','assessment-email','assessment-camera-checks','assessment-integrity-retention')
group by j.jobname,j.active order by j.jobname;

select max(r.created) filter (where r.status_code between 200 and 299) as last_worker_response,
  count(*) filter (where r.status_code >= 400 or r.timed_out or r.error_msg is not null) as recent_worker_failures,
  count(*) filter (where r.id is null and d.requested_at < now() - interval '75 seconds') as missing_worker_responses
from assessment.email_dispatches d left join net._http_response r on r.id=d.request_id and r.created >= d.requested_at
where d.requested_at > now() - interval '1 hour';

select count(*) filter (where sent_at is null and attempts < 12) as pending,
  count(*) filter (where sent_at is null and attempts >= 12) as exhausted,
  count(*) filter (where sent_at is not null and last_error is not null) as delivery_failures
from assessment.email_jobs;

select count(*) as overdue_attempts
from assessment.test_attempts where status='in_progress' and expires_at < now()-interval '30 seconds';

do $$
begin
  if not exists (select 1 from cron.job j join cron.job_run_details r using(jobid)
    where j.jobname='assessment-maintenance' and j.active and r.status='succeeded' and r.end_time > now() - interval '90 seconds') then
    raise exception 'Assessment maintenance has no recent successful run';
  end if;
  if not exists (select 1 from cron.job j join cron.job_run_details r using(jobid)
    where j.jobname='assessment-camera-checks' and j.active and r.status='succeeded' and r.end_time > now() - interval '90 seconds')
    or not exists (select 1 from cron.job where jobname='assessment-integrity-retention' and active) then
    raise exception 'Assessment camera checks or integrity retention are unavailable';
  end if;
  if not exists (select 1 from cron.job where jobname='assessment-email' and active) or
    not exists (select 1 from assessment.email_dispatches d join net._http_response r on r.id=d.request_id and r.created >= d.requested_at
      where d.requested_at > now() - interval '2 minutes' and r.status_code between 200 and 299) then
    raise exception 'Assessment email worker has no recent successful HTTP response';
  end if;
  if exists (select 1 from assessment.test_attempts where status='in_progress' and expires_at < now() - interval '30 seconds') then
    raise exception 'Assessment attempts are still active after their deadlines';
  end if;
end $$;
