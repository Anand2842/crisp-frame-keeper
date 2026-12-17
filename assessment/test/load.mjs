import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

process.loadEnvFile(".env.local");
const count = Number(process.argv[2] || 200);
const origin = "http://localhost:3000";
const supabaseUrl = "http://127.0.0.1:54321";
const db = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
assert.equal(process.env.SUPABASE_URL, supabaseUrl, "Run only against the dedicated local project");
assert.equal(process.env.APP_ORIGIN, origin);
assert.ok(Number.isInteger(count) && count >= 1 && count <= 200);
const location = process.env.ASSESSMENT_SUPABASE_WORKDIR || ".local-supabase";
const config = execFileSync("supabase", ["status", "--workdir", location, "-o", "env"], {
  encoding: "utf8", env: { ...process.env, DOCKER_CONTEXT: "colima-assessment" }, stdio: ["ignore", "pipe", "ignore"],
});
const secret = config.match(/^JWT_SECRET="([^"]+)"$/m)?.[1];
assert.ok(secret, "Local JWT secret is unavailable");
const id = randomUUID();
const administrator = randomUUID();
const address = (uuid) => uuid + "@benchmark.example.test";
const candidates = Array.from({ length: count }, () => randomUUID());
const questions = Array.from({ length: 40 }, () => randomUUID());
const options = [randomUUID(), randomUUID()];
const sql = (statement) => execFileSync("psql", [db, "-v", "ON_ERROR_STOP=1", "-Atq"], { input: statement, encoding: "utf8" });
const configuration = {
  title: "Local performance benchmark", description: "", questionCount: questions.length, durationSeconds: 1800,
  totalMarks: questions.length, passingMarks: 20, negativeMarking: false, mode: "one", randomization: "questions_options",
  startsAt: new Date(Date.now() - 60000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(),
  timezone: "Asia/Kolkata", simultaneous: true, notify: false, review: false,
};
const spec = {
  type: "single", text: "Select the correct option", options: options.map((value, index) => ({ id: value, text: "Option " + index, correct: index === 0 })),
  marks: 1, negative: 0, difficulty: "medium", topic: "Benchmark", explanation: "",
};
const roles = [[administrator, "admin"], ...candidates.map((candidate) => [candidate, "candidate"])];
const sessions = new Map(roles.map(([actor]) => [actor, randomUUID()]));
sql(`
  begin;
  insert into auth.users(instance_id,id,aud,role,email,email_confirmed_at,confirmation_token,recovery_token,
      email_change_token_new,email_change,email_change_token_current,reauthentication_token,created_at,updated_at)
    values ${roles.map(([actor]) => `('00000000-0000-0000-0000-000000000000','${actor}','authenticated','authenticated',
        '${address(actor)}',now(),'','','','','','',now(),now())`).join(",")};
  insert into auth.sessions(id,user_id,created_at,updated_at,aal)
    values ${roles.map(([actor]) => `('${sessions.get(actor)}','${actor}',now(),now(),'aal1')`).join(",")};
  insert into assessment.profiles(id,email,full_name,role) values ${roles.map(([actor, role]) =>
    `('${actor}','${address(actor)}','Local benchmark','${role}')`).join(",")};
  insert into assessment.tests(id,configuration,status,created_by) values ('${id}','${JSON.stringify(configuration)}','published','${administrator}');
  insert into assessment.questions(id,test_id,position,question) values ${questions.map((question, index) =>
    `('${question}','${id}',${index},'${JSON.stringify(spec)}')`).join(",")};
  insert into assessment.test_invitations(test_id,candidate_id,email,full_name,status,accepted_at) values
    ${candidates.map((actor) => `('${id}','${actor}','${address(actor)}','Benchmark candidate','accepted',now())`).join(",")};
  commit;`);

function token(user) {
  const payload = Buffer.from(JSON.stringify({
    sub: user, aud: "authenticated", role: "authenticated", email: address(user), session_id: sessions.get(user), aal: "aal1", exp: Math.floor(Date.now() / 1000) + 1800,
  })).toString("base64url");
  const data = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." + payload;
  return data + "." + createHmac("sha256", secret).update(data).digest("base64url");
}
const cookies = new Map(roles.map(([actor]) => [actor, `assessment_access=${token(actor)}; assessment_device=${randomUUID()}`]));
const durations = new Map();
async function api(user, path, name, data, method = "POST") {
  const start = performance.now();
  const response = await fetch(origin + "/api/v1/" + path, {
    method: data === undefined ? "GET" : method,
    body: data === undefined ? undefined : JSON.stringify(data),
    headers: { Origin: origin, Cookie: cookies.get(user), "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30000),
  });
  const envelope = await response.json();
  if (!response.ok) throw new Error(`${name}: ${response.status} ${JSON.stringify(envelope)}`);
  const results = durations.get(name) ?? [];
  results.push(performance.now() - start);
  durations.set(name, results);
  return envelope.data;
}

const monitor = createClient(supabaseUrl, process.env.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
await monitor.realtime.setAuth(token(administrator));
const writes = new Map();
const received = new Map();
const channel = monitor.channel("benchmark:" + id);
try {
  await api(administrator, "auth/session", "authenticated admin");
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Realtime subscription timed out")), 12000);
    channel.on("postgres_changes", { event: "INSERT", schema: "public", table: "assessment_updates", filter: "test_id=eq." + id },
      ({ new: row }) => { if (row.event_type === "answer.saved") received.set(row.attempt_id, performance.now()); })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") { clearTimeout(timeout); resolve(); }
      });
  });
  const attempts = await Promise.all(candidates.map((actor) => api(actor, `candidate/tests/${id}/start`, "attempt start", { acknowledged: true })));
  for (let sample = 0; sample < 20; sample++) {
    const dashboard = await api(administrator, `admin/tests/${id}/live`, "dashboard load");
    assert.equal(dashboard.length, count);
  }
  await Promise.all(candidates.map((actor, index) => api(actor,
    `candidate/attempts/${attempts[index].id}/activity`, "question navigation", { type: "question.viewed", questionId: questions[0] })));
  await Promise.all(candidates.map((actor, index) => {
    const attempt = attempts[index].id;
    writes.set(attempt, performance.now());
    return api(actor, `candidate/attempts/${attempt}/answers/${questions[0]}`, "answer persistence",
      { value: [options[0]], version: 1 }, "PUT");
  }));
  const waitUntil = performance.now() + 12000;
  while (received.size < count && performance.now() < waitUntil) await new Promise((resolve) => setTimeout(resolve, 50));
  const scoringStart = performance.now();
  await Promise.all(candidates.map((actor, index) => api(actor, `candidate/attempts/${attempts[index].id}/submit`, "submission acknowledgement", {})));
  const scoring = performance.now() - scoringStart;
  const records = await api(administrator, `admin/tests/${id}/results`, "authenticated results");
  assert.equal(records.length, count);
  assert.ok(records.every(({ result }) => result?.score === 1), "Every simultaneous submission must be evaluated");
  assert.equal(received.size, count, "Admin must receive every saved answer event");
  durations.set("admin live event", [...received].map(([attempt, time]) => time - writes.get(attempt)));
  const stats = Object.fromEntries([...durations].map(([name, values]) => {
    values.sort((a, b) => a - b);
    return [name, { samples: values.length, p95Ms: Math.round(values[Math.ceil(values.length * .95) - 1]), maxMs: Math.round(values.at(-1)) }];
  }));
  console.log(JSON.stringify({ simultaneousCandidates: count, scoringTotalMs: Math.round(scoring), stats }, null, 2));
  for (const [name, target] of [["dashboard load", 2500], ["question navigation", 500], ["answer persistence", 1000],
    ["admin live event", 2000], ["submission acknowledgement", 2000]]) assert.ok(stats[name].p95Ms < target, `${name} exceeded ${target} ms P95`);
  assert.ok(scoring < 10000, "Scoring exceeded 10 seconds");
} finally {
  await monitor.removeChannel(channel);
  monitor.realtime.disconnect();
  sql(`
    begin;
    delete from assessment.email_jobs where invitation_id in (select id from assessment.test_invitations where test_id='${id}');
    delete from assessment.candidate_activity where candidate_id in (${candidates.map((actor) => `'${actor}'`).join(",")});
    delete from assessment.candidate_answers where attempt_id in (select id from assessment.test_attempts where test_id='${id}');
    delete from assessment.test_attempts where test_id='${id}';
    delete from assessment.test_invitations where test_id='${id}';
    delete from public.assessment_updates where test_id='${id}';
    delete from assessment.tests where id='${id}';
    delete from assessment.profiles where email like '%@benchmark.example.test' and id in (${roles.map(([actor]) => `'${actor}'`).join(",")});
    delete from auth.users where email like '%@benchmark.example.test' and id in (${roles.map(([actor]) => `'${actor}'`).join(",")});
    commit;`);
}
