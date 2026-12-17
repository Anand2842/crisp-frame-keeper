import { test, expect, type Browser, type Page, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

const origin = "http://localhost:3000";
const url = "http://127.0.0.1:54321";
const database = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const sink = "http://127.0.0.1:43994";
const tag = randomUUID().slice(0, 8);
const adminEmail = `admin-${tag}@example.test`;

function sql(statement: string) {
  return execFileSync("psql", [database, "-v", "ON_ERROR_STOP=1", "-Atc", statement], { encoding: "utf8" }).trim();
}
async function jobs(api: APIRequestContext) {
  const response = await api.post("/api/v1/jobs/process", { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).data as { processed: number; failures: number };
}
async function magicLink(page: Page, email: string, requestLink = true) {
  if (requestLink) {
    await page.goto("/");
    await page.getByRole("textbox", { name: "Work email" }).fill(email);
    await page.getByRole("button", { name: "Send sign-in link" }).click();
    await expect(page.getByRole("status")).toContainText("If this address has access");
  }
  await jobs(page.request);
  const response = await page.request.get(sink + "/inbox?to=" + encodeURIComponent(email));
  const emails = await response.json() as { text: string }[];
  expect(emails.length, `email for ${email}`).toBeGreaterThan(0);
  const link = emails.at(-1)!.text.match(/http:\/\/localhost:3000\/confirm#token=[\w-]+/)?.[0];
  expect(link).toBeTruthy();
  await page.goto(link!);
  await page.getByRole("button", { name: "Continue to Aptitude" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  return link!;
}
async function api<T>(page: Page, path: string, data?: unknown, method = data === undefined ? "GET" : "POST") {
  const response = await page.request.fetch("/api/v1/" + path, { method, data, headers: { Origin: origin } });
  const envelope = await response.json();
  expect(response.ok(), `${method} ${path} ${JSON.stringify(envelope)}`).toBeTruthy();
  return envelope.data as T;
}
async function makeTest(admin: Page, mode: "one" | "all", size: number) {
  const title = `Assessment ${tag} ${mode}`;
  const configuration = {
    title, description: "Choose carefully and submit.", questionCount: size, durationSeconds: 1800,
    passingMarks: 1, negativeMarking: true, mode, randomization: "fixed",
    startsAt: new Date(Date.now() - 60000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    resultAt: new Date(Date.now() + 3_600_000).toISOString(), timezone: "Asia/Kolkata",
    simultaneous: false, notify: true, review: true,
  };
  const { id } = await api<{ id: string }>(admin, "admin/tests", configuration);
  const csv = "text,type,options,correct,marks,negative,explanation\n" +
    Array.from({ length: size }, (_, index) => `Question ${index + 1},single,Yes|No|Maybe|Skip,1,1,0.25,Explanation ${index + 1}`).join("\n");
  const upload = await admin.request.post(`/api/v1/admin/tests/${id}/import`, {
    headers: { Origin: origin }, multipart: { file: { name: "test.csv", mimeType: "text/csv", buffer: Buffer.from(csv) } },
  });
  expect(upload.ok(), await upload.text()).toBeTruthy();
  await api(admin, `admin/tests/${id}/publish`, {});
  return { id, title };
}

let admin: Page;
let adminLink: string;
test.beforeAll(async ({ browser }) => {
  if (process.env.SUPABASE_URL !== url || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.CRON_SECRET) {
    throw new Error("Browser tests require the dedicated local Supabase stack and assessment/.env.local.");
  }
  const service = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { data, error } = await service.auth.admin.createUser({ email: adminEmail, email_confirm: true });
  if (error) throw error;
  sql(`insert into assessment.profiles(id,email,full_name,role) values('${data.user.id}','${adminEmail}','Local Administrator','admin')`);
  admin = await browser.newPage();
  adminLink = await magicLink(admin, adminEmail);
});
test.afterAll(async () => { await admin?.close(); });

test("foundation separates roles and consumes a magic link once", async ({ browser }) => {
  const incognito = await browser.newPage();
  const unauthorized = await incognito.request.get("/api/v1/admin/tests");
  expect(unauthorized.status()).toBe(401);
  const crossSite = await incognito.request.post("/api/v1/auth/request-link", {
    headers: { Origin: "https://other.example" }, data: { email: adminEmail },
  });
  expect(crossSite.status()).toBe(403);
  await incognito.goto(adminLink);
  await incognito.getByRole("button", { name: "Continue to Aptitude" }).click();
  await expect(incognito.getByText("This sign-in link has expired or has already been used.")).toContainText("expired or has already been used");
  await expect(admin.getByRole("heading", { name: "Overview" })).toBeVisible();
  await incognito.close();
});

async function startCandidate(browser: Browser, assessmentId: string, suffix: string) {
  const email = `candidate-${tag}-${suffix}@example.test`;
  await api(admin, "admin/invitations", { testId: assessmentId, candidates: [
    { name: "Candidate " + suffix, email, department: "Operations", employeeId: "EMP-" + suffix },
  ] });
  const context = await browser.newContext();
  const page = await context.newPage();
  await magicLink(page, email, false);
  const forbidden = await page.request.get("/api/v1/admin/tests");
  expect(forbidden.status()).toBe(403);
  await page.getByRole("button", { name: "View instructions" }).click();
  await page.getByRole("checkbox", { name: "I have read" }).check();
  await page.getByRole("button", { name: "Start assessment" }).click();
  await expect(page.getByRole("heading", { name: "Question 1", exact: true })).toBeVisible();
  const [assigned] = await api<Array<{ attempt: string }>>(page, "candidate/tests");
  return { page, context, attempt: assigned.attempt, email };
}

test("40-question one-by-one exam recovers offline and updates admin live", async ({ browser }) => {
  const assessment = await makeTest(admin, "one", 40);
  const { page, context, attempt, email } = await startCandidate(browser, assessment.id, "one");
  await admin.getByRole("button", { name: "Live monitoring" }).click();
  await admin.getByLabel("Assessment", { exact: true }).selectOption(assessment.id);
  await expect(admin.getByRole("status")).toHaveText("Live", { timeout: 15000 });
  await admin.getByRole("button", { name: "Candidate one" }).click();
  const baseline = await api<{ expiresAt: string }>(page, `candidate/attempts/${attempt}`);
  const safe = await api<Array<{ id: string; options: { id: string; correct?: boolean }[] }>>(page, `candidate/attempts/${attempt}/questions`);
  expect(safe).toHaveLength(40);
  expect(JSON.stringify(safe)).not.toContain("Explanation");
  expect(safe[0].options.every((option) => option.correct === undefined)).toBe(true);
  await page.getByRole("radio", { name: "Yes", exact: true }).check();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(admin.getByRole("region", { name: "Individual candidate monitoring" }).getByRole("cell", { name: "Yes", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await context.setOffline(true);
  await page.getByRole("radio", { name: "No", exact: true }).check();
  await expect(page.getByText("Waiting for connection")).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Resume assessment" }).click();
  await expect(page.getByRole("radio", { name: "No", exact: true })).toBeChecked();
  expect((await api<{ expiresAt: string }>(page, `candidate/attempts/${attempt}`)).expiresAt).toBe(baseline.expiresAt);
  const stale = await page.request.put(`/api/v1/candidate/attempts/${attempt}/answers/${safe[0].id}`, {
    headers: { Origin: origin }, data: { value: [safe[0].options[1].id], version: 1 },
  });
  expect(stale.status()).toBe(409);
  const other = await browser.newPage();
  await magicLink(other, email);
  const locked = await other.request.get(`/api/v1/candidate/attempts/${attempt}`);
  expect(locked.status()).toBe(409);
  await other.close();
  const previous = await page.request.get(`/api/v1/candidate/results/${attempt}`);
  expect(previous.status()).toBe(404);
  await page.getByRole("button", { name: "Submit assessment" }).click();
  await expect(page.getByRole("dialog")).toContainText("2 answered · 38 unanswered");
  await page.getByRole("button", { name: "Confirm submission" }).click();
  await expect(page.getByRole("heading", { name: "Submission confirmed" })).toBeVisible();
  const submitted = await api<{ status: string; submittedAt: string }>(page, `candidate/attempts/${attempt}/submit`, {});
  expect(submitted.status).toBe("submitted");
  const late = await page.request.put(`/api/v1/candidate/attempts/${attempt}/answers/${safe[0].id}`, {
    headers: { Origin: origin }, data: { value: [safe[0].options[1].id], version: 2 },
  });
  expect(late.status()).toBe(409);
  expect((await page.request.get(`/api/v1/candidate/results/${attempt}`)).status()).toBe(404);
  sql(`update assessment.result_publications set scheduled_at=now()-interval '1 second' where test_id='${assessment.id}'`);
  await jobs(admin.request);
  await jobs(admin.request);
  const result = await api<{ score: number; correct: number; incorrect: number; unanswered: number }>(page, `candidate/results/${attempt}`);
  expect(result).toMatchObject({ score: 0.75, correct: 1, incorrect: 1, unanswered: 38 });
  const exportCSV = await admin.request.get(`/api/v1/admin/tests/${assessment.id}/export?format=csv`);
  expect(await exportCSV.text()).toContain('"0.75"');
  const exportXLSX = await admin.request.get(`/api/v1/admin/tests/${assessment.id}/export?format=xlsx`);
  expect((await exportXLSX.body()).subarray(0, 2).toString()).toBe("PK");
  const inbox = await (await admin.request.get(sink + "/inbox?to=" + encodeURIComponent(email))).json() as { subject: string }[];
  expect(inbox.filter((item) => item.subject.includes("results are available"))).toHaveLength(1);
  await context.close();
});

test("all-at-once presentation and automatic deadline submission", async ({ browser }) => {
  const assessment = await makeTest(admin, "all", 3);
  const { page, context, attempt } = await startCandidate(browser, assessment.id, "all");
  await expect(page.getByRole("heading", { name: "Question 3", exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Yes", exact: true }).last().check();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  sql(`update assessment.test_attempts set expires_at=now()-interval '1 second' where id='${attempt}'`);
  await jobs(admin.request);
  const finalized = await api<{ status: string; answers: Record<string, unknown> }>(page, `candidate/attempts/${attempt}`);
  expect(finalized.status).toBe("expired");
  expect(Object.keys(finalized.answers)).toHaveLength(1);
  await context.close();
});
