begin;
create table assessment.notification_logs (
  event_id text primary key,
  job_id uuid not null references assessment.email_jobs(id),
  event_type text not null,
  created_at timestamptz not null default now()
);
alter table assessment.notification_logs enable row level security;
create index on assessment.email_jobs(provider_id) where provider_id is not null;

create function public.assessment_delivery(event_key text, provider text, kind text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare job assessment.email_jobs; test uuid;
begin
  if kind not in ('email.delivered','email.opened','email.bounced','email.failed','email.complained','email.suppressed')
    then return true; end if;
  select * into job from assessment.email_jobs where provider_id=provider;
  if not found then return false; end if;
  insert into assessment.notification_logs(event_id,job_id,event_type) values(event_key,job.id,kind) on conflict do nothing;
  if not found then return true; end if;
  if kind in ('email.bounced','email.failed','email.complained','email.suppressed') then
    update assessment.email_jobs set last_error=kind where id=job.id;
  elsif job.kind in ('invitation','resend','reminder') then
    update assessment.test_invitations
      set status=case when kind='email.opened' then 'opened' else 'delivered' end
      where id=job.invitation_id and
        (status='sent' or status='delivered' and kind='email.opened')
      returning test_id into test;
    if found then insert into public.assessment_updates(test_id,event_type) values(test,kind); end if;
  end if;
  return true;
end $$;
revoke execute on function public.assessment_delivery(text,text,text) from public, anon, authenticated;
grant execute on function public.assessment_delivery(text,text,text) to service_role;
commit;
