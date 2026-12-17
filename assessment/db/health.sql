\set ON_ERROR_STOP on

select j.jobname, max(r.end_time) filter (where r.status='succeeded') as last_success,
  count(*) filter (where r.status='failed' and r.start_time > now()-interval '1 hour') as recent_failures
from cron.job j left join cron.job_run_details r using (jobid)
where j.jobname in ('assessment-maintenance','assessment-email')
group by j.jobname order by j.jobname;

select count(*) filter (where sent_at is null and attempts < 12) as pending,
  count(*) filter (where sent_at is null and attempts >= 12) as exhausted,
  count(*) filter (where sent_at is not null and last_error is not null) as delivery_failures
from assessment.email_jobs;

select count(*) as overdue_attempts
from assessment.test_attempts where status='in_progress' and expires_at < now()-interval '30 seconds';
