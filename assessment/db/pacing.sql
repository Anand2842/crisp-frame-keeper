begin;
-- Timed questions: when a test sets questionSeconds, each question has its own clock and the candidate cannot go back.
alter table assessment.test_attempts add column if not exists question_started_at timestamptz;

-- Moves a timed attempt past every question whose time (plus a 2-second network grace) has run out.
-- When the last question's time runs out, the attempt is submitted with the answers already saved.
create or replace function assessment.pace(a assessment.test_attempts, at_time timestamptz)
returns assessment.test_attempts language plpgsql set search_path = pg_catalog as $$
declare
  step integer := coalesce((a.configuration_snapshot->>'questionSeconds')::int, 0);
  pos integer; total integer; steps integer; started timestamptz;
begin
  if step <= 0 or a.status <> 'in_progress' then return a; end if;
  step := step + 2;
  total := jsonb_array_length(a.question_order);
  select n - 1 into pos from jsonb_array_elements(a.question_order) with ordinality q(el, n)
    where el->>'id' = a.current_question::text;
  pos := coalesce(pos, 0);
  started := coalesce(a.question_started_at, a.started_at);
  steps := floor(extract(epoch from at_time - started) / step)::int;
  if steps <= 0 then return a; end if;
  if pos + steps >= total then return assessment.finalize(a, at_time); end if;
  update assessment.test_attempts set current_question = (a.question_order->(pos + steps)->>'id')::uuid,
    question_started_at = started + make_interval(secs => steps * step) where id = a.id returning * into a;
  return a;
end $$;
revoke execute on function assessment.pace(assessment.test_attempts, timestamptz) from public, anon, authenticated;
commit;
