\set ON_ERROR_STOP on
begin;
do $$
declare
  questions jsonb := '[
    {"id":"single","type":"single","marks":2,"negative":0.5,"options":[{"id":"a","correct":true},{"id":"b","correct":false}]},
    {"id":"multi","type":"multiple","marks":4,"negative":1,"partial":true,"options":[{"id":"a","correct":true},{"id":"b","correct":true},{"id":"c","correct":false}]},
    {"id":"number","type":"number","marks":2,"negative":1,"value":5,"tolerance":0.1,"options":[]},
    {"id":"blank","type":"single","marks":1,"negative":1,"options":[{"id":"a","correct":true}]}]';
  config jsonb := '{"negativeMarking":true,"passingMarks":3}';
  score jsonb;
begin
  score := assessment.score(questions,'{"single":["b"],"multi":["a"],"number":5.1,"blank":[]}',config);
  if score->>'score' <> '3.5000' or score->>'correct' <> '1' or score->>'incorrect' <> '2'
     or score->>'unanswered' <> '1' or score->>'total' <> '9' or score->>'passed' <> 'true' then
    raise exception 'Unexpected scoring result: %', score;
  end if;
  score := assessment.score(questions,'{"single":["a"],"multi":["b","a"],"number":5.101}',config);
  if (score->>'score')::numeric <> 5 or score->>'correct' <> '2' then
    raise exception 'Exact-set or tolerance boundary mismatch: %', score;
  end if;
  if assessment.safe_questions(questions)::text ~ '"(correct|tolerance|value|negative|partial|explanation)"\s*:' then
    raise exception 'Private scoring fields leaked into candidate questions';
  end if;
end $$;
rollback;
