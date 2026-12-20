begin;
-- Administrator password sign-in: count attempts per client and per email each hour, and refuse beyond the limit.
create or replace function public.assessment_password_attempt(target text, source text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare by_source integer; by_email integer; window_start timestamptz := date_trunc('hour', clock_timestamp());
begin
  insert into assessment.login_limits values('password-source:' || source, window_start, 1) on conflict(scope, bucket)
    do update set requests = assessment.login_limits.requests + 1 returning requests into by_source;
  insert into assessment.login_limits values('password-email:' || target, window_start, 1) on conflict(scope, bucket)
    do update set requests = assessment.login_limits.requests + 1 returning requests into by_email;
  return by_source <= 30 and by_email <= 10;
end $$;
revoke execute on function public.assessment_password_attempt(text, text) from public, anon, authenticated;
grant execute on function public.assessment_password_attempt(text, text) to service_role;
commit;
