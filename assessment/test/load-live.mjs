// Runs synthetic candidates through a deployed site: link sign-in, start, 30 timed questions, reconnects, submission.
// node test/load-live.mjs <env file> <psql command> [candidates=300] [min seconds per question=8] [max=20]
// Email dispatch is paused for the run. Every synthetic row is deleted afterwards, before dispatch resumes.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [envFile, psql, countArg = "300", minArg = "8", maxArg = "20"] = process.argv.slice(2);
const env = Object.fromEntries(readFileSync(envFile, "utf8").split("\n").map((line) => line.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean)
  .map(([, key, value]) => [key, value.replace(/^(["'])(.*)\1$/, "$2")]));
const count = Number(countArg), pace = [Number(minArg) * 1000, Number(maxArg) * 1000];
assert.ok(count >= 1 && count <= 400 && pace[0] <= pace[1]);
const origin = env.APP_ORIGIN, api = origin + "/api/v1/";
const test = randomUUID(), domain = `load-${test.slice(0, 8)}.example.test`;
const [command, ...commandArgs] = psql.split(" ");
const sql = (statement) => execFileSync(command, [...commandArgs, "-Atq"], { input: statement, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], maxBuffer: 1e8 }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const between = (low, high) => low + Math.random() * (high - low);
const sign = (purpose, value) => createHmac("sha256", Buffer.from(env.EMAIL_JOB_KEY, "base64")).update(purpose + ":" + value).digest("base64url");
const linkKey = (email) => Buffer.from(email).toString("base64url") + "." + sign("invitation", email);

const timings = new Map(), failures = new Map(), saved = new Map();
let phase = "sign-in", unrecovered = 0, finished = 0;
const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

class Browser {
  cookies = new Map();
  async call(name, path, body, method = "POST") {
    const started = performance.now();
    try {
      const response = await fetch(path.startsWith("/") ? origin + path : api + path, {
        method: body === undefined ? "GET" : method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { Origin: origin, "Content-Type": "application/json", Cookie: [...this.cookies].map((pair) => pair.join("=")).join("; ") },
        signal: AbortSignal.timeout(30000),
      });
      for (const cookie of response.headers.getSetCookie()) { const [pair] = cookie.split(";"); const at = pair.indexOf("="); this.cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
      const text = await response.text();
      if (path.startsWith("/")) return response.ok;
      let result; try { result = JSON.parse(text); } catch { result = { error: { code: "NOT_JSON_" + response.status } }; }
      if (!response.ok) throw Object.assign(new Error(result.error?.code), { status: response.status });
      return result.data;
    } catch (error) {
      bump(failures, `${phase} | ${name} | ${error.status ?? "network"} ${error.message}`);
      throw error;
    } finally { (timings.get(name) ?? timings.set(name, []).get(name)).push(performance.now() - started); }
  }
  // Repeat server errors as the exam page does; a refusal (4xx) is final.
  async sure(...args) {
    for (let attempt = 0; ; attempt++) {
      try { return await this.call(...args); }
      catch (error) { if (attempt >= 6 || error.status && error.status < 500) throw error; await sleep(Math.min(15000, 500 * 2 ** attempt)); }
    }
  }
  async open(email) {
    await this.call("page", "/confirm");
    await this.sure("sign in", "auth/callback", { key: linkKey(email) });
    await this.sure("session", "auth/session");
    return this.sure("test list", "candidate/tests");
  }
}

async function candidate(index, opensAt) {
  const email = `candidate-${index}@${domain}`;
  let browser = new Browser();
  await sleep(between(0, 45000)); // Everyone opens their link within 45 seconds.
  const tests = await browser.open(email);
  assert.equal(tests.length, 1);
  await browser.sure("instructions", `candidate/tests/${test}/instructions`);
  await sleep(Math.max(0, opensAt - Date.now()) + between(0, 5000)); // Everyone presses Start within 5 seconds.
  const { id } = await browser.sure("start", `candidate/tests/${test}/start`, { acknowledged: true });
  const path = `candidate/attempts/${id}`;
  await browser.sure("resume", path);
  let [question] = await browser.sure("question", path + "/questions");
  const answers = new Map(); saved.set(id, answers);
  const pulse = setInterval(() => browser.call("heartbeat", path + "/activity", { type: "attempt.heartbeat" }).catch(() => undefined), 30000);
  const rejoinAt = index % 10 === 0 ? 5 + index % 20 : -1;
  try {
    for (let position = 0; position < 30; position++) {
      await sleep(between(...pace));
      if (position === rejoinAt) { // One in ten reopens the link in a new browser; the old one must be refused.
        const previous = browser; browser = new Browser();
        await browser.open(email);
        [question] = await browser.sure("question", path + "/questions");
        const refused = await previous.call("old browser", path).then(() => "ALLOWED", (error) => error.message);
        if (refused !== "SESSION_CONFLICT") { unrecovered++; console.error("old browser was", refused); }
      }
      if (Math.random() < 0.1) await browser.call("tab switch", path + "/activity", { type: "browser.visibility", hidden: true }).catch(() => undefined);
      if (Math.random() < 0.95) {
        const value = [question.options[Math.floor(Math.random() * question.options.length)].id];
        await browser.sure("save answer", `${path}/answers/${question.id}`, { value, version: 1 }, "PUT");
        answers.set(question.id, value[0]);
      }
      if (position === 29) break;
      await browser.sure("next question", path + "/activity", { type: "question.advance", questionId: question.id });
      const [next] = await browser.sure("question", path + "/questions");
      assert.notEqual(next.id, question.id);
      question = next;
    }
    const result = await browser.sure("submit", path + "/submit", {});
    assert.equal(result.status, "submitted");
    finished++;
  } finally { clearInterval(pulse); }
}

let monitoring = true;
async function administrator(actor) { // The Live screen's query, every 10 seconds.
  while (monitoring) {
    const started = performance.now();
    const response = await fetch(env.SUPABASE_URL + "/rest/v1/rpc/assessment_admin", { method: "POST", signal: AbortSignal.timeout(30000),
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, "Content-Type": "application/json", ...(env.SUPABASE_SERVICE_ROLE_KEY.startsWith("sb_") ? {} : { Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY }) },
      body: JSON.stringify({ actor, action: "live", target: test, payload: { offset: 0 } }) }).catch(() => null);
    if (!response?.ok) bump(failures, `${phase} | admin live | ${response?.status ?? "network"}`);
    (timings.get("admin live") ?? timings.set("admin live", []).get("admin live")).push(performance.now() - started);
    await sleep(10000);
  }
}

const mails = `select id from assessment.email_jobs where recipient like '%@${domain}'`;
const waiting = () => Number(sql(`select count(*) from assessment.email_jobs where sent_at is null`));
assert.equal(waiting(), 0, "Unsent email exists; stop and check it first");
const opensAt = Date.now() + 65000;
const administratorId = sql(`
  begin;
  select cron.alter_job(jobid, active := false) from cron.job where jobname='assessment-email';
  insert into assessment.tests(id,status,created_by,configuration)
    select '${test}','published',id,jsonb_build_object('title','Load test','description','','questionCount',30,'durationSeconds',1800,'questionSeconds',55,
      'totalMarks',30,'passingMarks',0,'negativeMarking',false,'mode','one','randomization','questions_options','scanShield',true,'notify',false,'review',false,
      'simultaneous',true,'resultAt',null,'timezone','Asia/Kolkata','requireCamera',false,'cameraMonitoring',false,
      'startsAt','${new Date(opensAt).toISOString()}','endsAt','${new Date(opensAt + 3600000).toISOString()}')
    from assessment.profiles where role='admin' and enabled order by created_at limit 1;
  insert into assessment.questions(test_id,position,question) select '${test}',n,jsonb_build_object('type','single','text',repeat('Load question ' || n || ' ',14),
    'marks',1,'negative',0,'difficulty','medium','topic','Load','explanation',repeat('Explanation ',18),'options',
    (select jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'text',repeat('Option ' || o || ' ',5),'correct',o=1)) from generate_series(1,4) o)) from generate_series(0,29) n;
  insert into assessment.test_invitations(test_id,email,full_name,status) select '${test}','candidate-' || n || '@${domain}','Load candidate ' || n,'delivered' from generate_series(0,${count - 1}) n;
  commit;
  select created_by from assessment.tests where id='${test}';`).split("\n").at(-1);
console.log(`Load test ${test}: ${count} candidates, ${minArg}-${maxArg} s per question. Email dispatch paused.`);
const report = () => console.log(`${new Date().toISOString().slice(11, 19)} ${phase}: ${finished}/${count} submitted, ${[...failures.values()].reduce((a, b) => a + b, 0)} failed requests`);
const ticker = setInterval(report, 30000);
setTimeout(() => { phase = "exam"; }, opensAt - Date.now());
let integrity;
try {
  const admin = administrator(administratorId);
  const outcomes = await Promise.allSettled(Array.from({ length: count }, (_, index) => candidate(index, opensAt)));
  monitoring = false; await admin;
  for (const outcome of outcomes) if (outcome.status === "rejected") { unrecovered++; bump(failures, "GAVE UP | " + outcome.reason.message); }
  const stored = JSON.parse(sql(`select coalesce(jsonb_object_agg(a.id,jsonb_build_object('status',a.status,'answered',(a.result->>'correct')::int+(a.result->>'incorrect')::int,
    'answers',(select coalesce(jsonb_object_agg(question_id,answer->>0),'{}') from assessment.candidate_answers where attempt_id=a.id))),'{}') from assessment.test_attempts a where a.test_id='${test}'`));
  let lost = 0, expected = 0, wrong = 0;
  for (const [id, answers] of saved) {
    for (const [question, value] of answers) { expected++; if (stored[id]?.answers[question] !== value) lost++; }
    if (stored[id]?.status !== "submitted" || stored[id].answered !== answers.size) wrong++;
  }
  integrity = { attempts: Object.keys(stored).length, submitted: finished, answersConfirmed: expected, answersLost: lost, attemptsNotScoredCorrectly: wrong, candidatesWhoGaveUp: unrecovered };
} finally {
  clearInterval(ticker);
  const people = `select id from auth.users where email like '%@${domain}'`;
  const attempts = `select id from assessment.test_attempts where test_id='${test}'`;
  console.log("Cleanup:", sql(`
    begin;
    delete from assessment.email_jobs where id in (${mails}) or invitation_id in (select id from assessment.test_invitations where test_id='${test}');
    delete from assessment.candidate_activity where attempt_id in (${attempts}) or candidate_id in (${people});
    delete from assessment.candidate_answers where attempt_id in (${attempts});
    delete from assessment.test_attempts where test_id='${test}';
    delete from assessment.test_invitations where test_id='${test}';
    delete from assessment.audit_logs where actor_id in (${people});
    delete from public.assessment_updates where test_id='${test}';
    delete from assessment.tests where id='${test}';
    delete from assessment.profiles where id in (${people});
    delete from auth.users where email like '%@${domain}';
    commit;
    select 'left over: ' || (select count(*) from auth.users where email like '%@${domain}') + (select count(*) from assessment.tests where id='${test}')
      + (select count(*) from assessment.email_jobs where recipient like '%@${domain}');`));
  if (waiting() === 0) { sql("select cron.alter_job(jobid, active := true) from cron.job where jobname='assessment-email'"); console.log("No email waiting. Dispatch resumed."); }
  else console.error("EMAIL IS WAITING: dispatch left paused. Check assessment.email_jobs.");
}
report();
console.table(Object.fromEntries([...timings].map(([name, values]) => { values.sort((a, b) => a - b); const at = (p) => Math.round(values[Math.min(values.length - 1, Math.floor(values.length * p))]);
  return [name, { requests: values.length, p50: at(.5), p95: at(.95), p99: at(.99), max: Math.round(values.at(-1)) }]; })));
console.log("Failures:", failures.size ? Object.fromEntries([...failures].sort((a, b) => b[1] - a[1])) : "none");
console.log("Integrity:", integrity);
