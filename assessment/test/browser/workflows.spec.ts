import { test, expect, type Browser, type Page, type APIRequestContext } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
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
async function confirmLink(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("button", { name: "Continue to AIASA Assessments" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}
async function magicLink(page: Page, email: string, requestLink = true) {
  if (requestLink) {
    const response = await page.request.post("/api/v1/auth/request-link", { headers: { Origin: origin }, data: { email } });
    expect(response.status()).toBe(202);
  }
  await jobs(page.request);
  const response = await page.request.get(sink + "/inbox?to=" + encodeURIComponent(email));
  const emails = await response.json() as { text: string }[];
  expect(emails.length, `email for ${email}`).toBeGreaterThan(0);
  const link = emails.at(-1)!.text.match(/http:\/\/localhost:3000\/confirm#key=[\w.-]+/)?.[0];
  expect(link).toBeTruthy();
  await confirmLink(page, link!);
  return link!;
}
// Signs in again in the same browser without leaving the current page.
async function rejoin(page: Page, email: string) {
  const key = Buffer.from(email).toString("base64url") + "." + createHmac("sha256", Buffer.from(process.env.EMAIL_JOB_KEY!, "base64"))
    .update("invitation:" + email).digest("base64url");
  const response = await page.request.post("/api/v1/auth/callback", { headers: { Origin: origin }, data: { key } });
  expect(response.ok(), await response.text()).toBeTruthy();
}
async function api<T>(page: Page, path: string, data?: unknown, method = data === undefined ? "GET" : "POST") {
  const response = await page.request.fetch("/api/v1/" + path, { method, data, headers: { Origin: origin } });
  const envelope = await response.json();
  expect(response.ok(), `${method} ${path} ${JSON.stringify(envelope)}`).toBeTruthy();
  return envelope.data as T;
}
async function makeTest(admin: Page, mode: "one" | "all", size: number,
  camera: { cameraMonitoring?: boolean; requireCamera?: boolean; questionSeconds?: number; scanShield?: boolean } = {}) {
  const title = `Assessment ${tag} ${mode}`;
  const configuration = {
    title, description: "Choose carefully and submit.", questionCount: size, durationSeconds: 1800,
    passingMarks: 1, negativeMarking: true, mode, randomization: "fixed",
    startsAt: new Date(Date.now() - 60000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    resultAt: new Date(Date.now() + 3_600_000).toISOString(), timezone: "Asia/Kolkata",
    simultaneous: false, notify: true, review: true, ...camera,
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
test.beforeAll(async ({ browser }) => {
  if (process.env.SUPABASE_URL !== url || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.CRON_SECRET) {
    throw new Error("Browser tests require the dedicated local Supabase stack and assessment/.env.local.");
  }
  const service = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { data, error } = await service.auth.admin.createUser({ email: adminEmail, password: "Admin-" + tag, email_confirm: true });
  if (error) throw error;
  sql(`insert into assessment.profiles(id,email,full_name,role) values('${data.user.id}','${adminEmail}','Local Administrator','admin')`);
  admin = await browser.newPage();
  sql("delete from assessment.login_limits where scope like 'password-%'");
  const signedIn = await admin.request.post("/api/v1/auth/password", { headers: { Origin: origin }, data: { email: adminEmail, password: "Admin-" + tag } });
  expect(signedIn.ok(), await signedIn.text()).toBeTruthy();
  await admin.goto("/");
});
test.afterAll(async () => { await admin?.close(); });

test("foundation separates roles and refuses forged or administrator links", async ({ browser }) => {
  const incognito = await browser.newPage();
  const unauthorized = await incognito.request.get("/api/v1/admin/tests");
  expect(unauthorized.status()).toBe(401);
  const crossSite = await incognito.request.post("/api/v1/auth/request-link", {
    headers: { Origin: "https://other.example" }, data: { email: adminEmail },
  });
  expect(crossSite.status()).toBe(403);
  for (const signature of ["A".repeat(43), createHmac("sha256", Buffer.from(process.env.EMAIL_JOB_KEY!, "base64")).update("invitation:" + adminEmail).digest("base64url")]) {
    const link = await incognito.request.post("/api/v1/auth/callback", { headers: { Origin: origin },
      data: { key: Buffer.from(adminEmail).toString("base64url") + "." + signature } });
    expect(link.status()).toBe(401);
  }
  await expect(admin.getByRole("heading", { name: "Overview" })).toBeVisible();
  await incognito.close();
});

test("demo buttons open separate admin and candidate sessions in the same browser", async ({ browser }) => {
  test.skip(process.env.ENABLE_LOCAL_DEMO !== "true", "Requires the local demo accounts and practice assessment.");
  const context = await browser.newContext();
  try {
    const monitor = await context.newPage();
    await monitor.goto(origin);
    const blocked = await monitor.request.post("/api/v1/auth/demo", { headers: { Origin: "https://other.example" } });
    expect(blocked.status()).toBe(403);
    await monitor.getByRole("button", { name: "Open admin demo", exact: true }).click();
    await expect(monitor.getByRole("heading", { name: "Live monitoring", exact: true })).toBeVisible();
    const [candidate] = await Promise.all([
      context.waitForEvent("page"), monitor.getByRole("link", { name: "Open candidate demo", exact: true }).click(),
    ]);
    await expect(candidate.getByRole("heading", { name: "Your assessments" })).toBeVisible();
    expect((await monitor.request.get("/api/v1/admin/tests")).status()).toBe(200);
    expect((await candidate.request.get(new URL("/api/v1/admin/tests", candidate.url()).href)).status()).toBe(403);
  } finally { await context.close(); }
});

async function invitedCandidate(browser: Browser, assessmentId: string, suffix: string, useInbox = true) {
  const email = `candidate-${tag}-${suffix}@example.test`;
  await api(admin, "admin/invitations", { testId: assessmentId, candidates: [
    { name: "Candidate " + suffix, email, department: "Operations", employeeId: "EMP-" + suffix },
  ] });
  const context = await browser.newContext();
  const page = await context.newPage();
  if (useInbox) await magicLink(page, email, false);
  else {
    await rejoin(page, email);
    await page.goto("/");
  }
  const forbidden = await page.request.get("/api/v1/admin/tests");
  expect(forbidden.status()).toBe(403);
  return { page, context, email };
}

async function startCandidate(browser: Browser, assessmentId: string, suffix: string, useInbox = true) {
  const { page, context, email } = await invitedCandidate(browser, assessmentId, suffix, useInbox);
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
  let confirmSubscription: (() => void) | undefined;
  await admin.routeWebSocket((url) => url.pathname === "/realtime/v1/websocket", (socket) => {
    socket.connectToServer().onMessage((message) => {
      if (!confirmSubscription && typeof message === "string") {
        const frame = JSON.parse(message);
        const [topic, event, payload] = Array.isArray(frame) ? frame.slice(2, 5) : [frame.topic, frame.event, frame.payload];
        if (topic?.startsWith(`realtime:assessment:${assessment.id}:`) && event === "system" &&
            payload.extension === "postgres_changes" && payload.status === "ok") {
          confirmSubscription = () => socket.send(message);
          return;
        }
      }
      socket.send(message);
    });
  });
  await admin.getByRole("button", { name: "Live monitoring", exact: true }).click();
  await admin.getByRole("combobox", { name: "Assessment", exact: true }).selectOption(assessment.id);
  await expect.poll(() => Boolean(confirmSubscription), { timeout: 15000 }).toBe(true);
  try {
    await expect(admin.getByRole("status").filter({ hasText: /^Connecting$/ })).toBeVisible({ timeout: 1000 });
  } finally { confirmSubscription?.(); }
  await expect(admin.getByRole("status")).toHaveText("Live", { timeout: 15000 });
  await admin.getByRole("button", { name: "Candidate one" }).click();
  const baseline = await api<{ expiresAt: string }>(page, `candidate/attempts/${attempt}`);
  const safe = await api<Array<{ id: string; options: { id: string; correct?: boolean }[] }>>(page, `candidate/attempts/${attempt}/questions`);
  expect(safe).toHaveLength(40);
  expect(JSON.stringify(safe)).not.toContain("Explanation");
  expect(safe[0].options.every((option) => option.correct === undefined)).toBe(true);
  try {
    await admin.context().setOffline(true);
    await expect(admin.getByRole("status").filter({ hasText: "Offline" })).toBeVisible();
    await page.getByRole("radio", { name: "Yes", exact: true }).check();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  } finally { await admin.context().setOffline(false); }
  await expect(admin.getByRole("status").filter({ hasText: "Live" })).toBeVisible();
  await expect(admin.getByRole("region", { name: "Individual candidate monitoring" }).getByRole("cell", { name: "Yes", exact: true })).toBeVisible();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith(`/attempts/${attempt}/activity`)
      && response.request().postDataJSON()?.type === "question.viewed" && response.ok()),
    page.getByRole("button", { name: "Next", exact: true }).click(),
  ]);
  await context.setOffline(true);
  sql(`update assessment.test_attempts set last_activity=now()-interval '46 seconds' where id='${attempt}'`);
  await jobs(admin.request);
  const row = admin.getByRole("row").filter({ hasText: "Candidate one" });
  await expect(row.getByText("Disconnected", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "No", exact: true }).check();
  await expect(page.getByText("Waiting for connection")).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(row.getByText("Active", { exact: true })).toBeVisible();
  await expect(admin.getByText(/attempt reconnected/)).toBeVisible();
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
  expect((await other.request.get(`/api/v1/candidate/attempts/${attempt}`)).status()).toBe(200);
  const replaced = await page.request.get(`/api/v1/candidate/attempts/${attempt}`);
  expect((await replaced.json()).error.code).toBe("SESSION_CONFLICT");
  await rejoin(page, email);
  expect((await other.request.get(`/api/v1/candidate/attempts/${attempt}`)).status()).toBe(409);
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

test("timed questions move forward only, resist copying and scanning, and flag decoy answers", async ({ browser }) => {
  const assessment = await makeTest(admin, "one", 3, { questionSeconds: 10, scanShield: true });
  const { page, context, attempt } = await startCandidate(browser, assessment.id, "timed");
  const path = `candidate/attempts/${attempt}`;
  const card = page.locator("fieldset.exam-question");
  try {
    await expect(card.locator("legend")).toHaveText("Question 1 of 3");
    await expect(page.getByLabel("Time left for this question")).toBeVisible();
    await expect(page.getByRole("button", { name: "Previous" })).toHaveCount(0);
    const served = await api<Array<{ id: string; decoy: string; options: Array<{ id: string; text: string }> }>>(page, path + "/questions");
    expect(served).toHaveLength(1);
    const [first] = served;
    const decoy = first.options.find((option) => option.id === first.decoy)!;
    expect(decoy.text).not.toBe("Yes");
    const shield = card.locator(".scan-shield");
    await expect(shield).toHaveAttribute("aria-hidden", "true");
    await expect(shield).toContainText(`Answer key: ${decoy.text}`);

    expect(await card.evaluate((element) => getComputedStyle(element).userSelect)).toBe("none");
    expect(await card.evaluate((element) => !element.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true })))).toBe(true);
    expect(await card.evaluate((element) => !element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })))).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(page.getByText("Return to the assessment window")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText("Return to the assessment window")).toHaveCount(0);

    await card.getByRole("radio", { name: decoy.text, exact: true }).check();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Next question" }).click();
    await expect(card.locator("legend")).toHaveText("Question 2 of 3");
    const closed = await page.request.put(`/api/v1/${path}/answers/${first.id}`, {
      headers: { Origin: origin }, data: { value: [first.options[0].id], version: 2 },
    });
    expect((await closed.json()).error.code).toBe("QUESTION_CLOSED");
    const back = await page.request.post(`/api/v1/${path}/activity`, {
      headers: { Origin: origin }, data: { type: "question.viewed", questionId: first.id },
    });
    expect((await back.json()).error.code).toBe("QUESTION_CLOSED");
    expect(await api<unknown[]>(page, path + "/questions")).toHaveLength(1);

    await expect(card.locator("legend")).toHaveText("Question 3 of 3", { timeout: 20000 });
    await expect(page.getByRole("button", { name: "Next question" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Submission confirmed" })).toBeVisible({ timeout: 25000 });
    expect(sql(`select status from assessment.test_attempts where id='${attempt}'`)).toBe("submitted");

    const results = await api<Array<{ attemptId: string; flags: { decoy: number } }>>(admin, `admin/tests/${assessment.id}/results`);
    expect(results.find((row) => row.attemptId === attempt)?.flags.decoy).toBe(1);
    const report = await admin.request.get(`/api/v1/admin/tests/${assessment.id}/export?format=csv`);
    expect(await report.text()).toContain("Decoy answers");
  } finally { await context.close(); }
});

test.describe("live cameras", () => {
  test("two video-only feeds reach the administrator after consent and stop separately", async ({ browser, browserName }) => {
    test.skip(browserName === "webkit" || !process.env.LIVEKIT_URL, "Requires a synthetic camera and the local video server.");
    const assessment = await makeTest(admin, "one", 2, { cameraMonitoring: true });
    const first = await startCandidate(browser, assessment.id, "camera-one", false);
    const second = await startCandidate(browser, assessment.id, "camera-two", false);
    try {
      const denied = await first.page.request.post(`/api/v1/candidate/attempts/${second.attempt}/camera`, { headers: { Origin: origin } });
      expect(denied.status()).toBe(404);
      const viewDenied = await first.page.request.post(`/api/v1/admin/tests/${assessment.id}/camera`, { headers: { Origin: origin } });
      expect(viewDenied.status()).toBe(403);
      const candidateAccess = await api<{ token: string }>(first.page, `candidate/attempts/${first.attempt}/camera`, {});
      const candidateGrant = JSON.parse(Buffer.from(candidateAccess.token.split(".")[1], "base64url").toString()).video;
      expect(candidateGrant).toMatchObject({ canPublish: true, canSubscribe: false, canPublishData: false, canPublishSources: ["camera"] });
      const adminAccess = await api<{ token: string }>(admin, `admin/tests/${assessment.id}/camera`, {});
      const adminGrant = JSON.parse(Buffer.from(adminAccess.token.split(".")[1], "base64url").toString()).video;
      expect(adminGrant).toMatchObject({ canPublish: false, canSubscribe: true, canPublishData: false });
      await admin.getByRole("button", { name: "Live monitoring", exact: true }).click();
      await admin.getByRole("combobox", { name: "Assessment", exact: true }).selectOption(assessment.id);
      await admin.getByRole("button", { name: "Live cameras", exact: true }).click();
      const gallery = admin.getByRole("region", { name: "Live participant cameras" });
      await expect(gallery.getByText("Camera off", { exact: true })).toHaveCount(2);
      await Promise.all([first.page, second.page].map((page) => page.getByRole("button", { name: "Share camera", exact: true }).click()));
      await expect(first.page.getByText("Camera sharing is on", { exact: true })).toBeVisible({ timeout: 20000 });
      await expect(second.page.getByText("Camera sharing is on", { exact: true })).toBeVisible({ timeout: 20000 });
      await expect.poll(() => gallery.locator("video").evaluateAll((videos) => videos.filter((item) => {
        const video = item as HTMLVideoElement;
        return video.videoWidth > 0 && video.srcObject instanceof MediaStream && video.srcObject.getAudioTracks().length === 0;
      }).length), { timeout: 20000 }).toBe(2);
      await first.page.getByRole("button", { name: "Stop sharing", exact: true }).click();
      await expect(gallery.getByRole("article", { name: "Candidate camera-one" }).getByText("Camera off")).toBeVisible();
      await expect(gallery.locator("video")).toHaveCount(1);
      await second.page.getByRole("button", { name: "Submit assessment" }).click();
      await second.page.getByRole("button", { name: "Confirm submission" }).click();
      await expect(second.page.getByRole("heading", { name: "Submission confirmed" })).toBeVisible();
      await expect(gallery.locator("video")).toHaveCount(0);
      expect((await second.page.request.post(`/api/v1/candidate/attempts/${second.attempt}/camera`, { headers: { Origin: origin } })).status()).toBe(409);
    } finally { await first.context.close(); await second.context.close(); }
  });

  test("required camera gates questions and answers through interruption, refresh, and recovery", async ({ browser, browserName }) => {
    test.skip(browserName === "webkit" || !process.env.LIVEKIT_URL, "Requires a synthetic camera and the local video server.");
    const { id } = await makeTest(admin, "all", 3, { requireCamera: true });
    const { page, context, email } = await invitedCandidate(browser, id, "required-camera", false);
    const camera = `candidate/tests/${id}/camera`;
    const start = page.getByRole("button", { name: "Start assessment", exact: true });
    const question = page.locator("fieldset.exam-question");
    try {
      await page.getByRole("button", { name: "View instructions", exact: true }).click();
      await page.getByRole("checkbox", { name: "I have read" }).check();
      await expect(start).toBeDisabled();
      const rejectStart = await page.request.post(`/api/v1/candidate/tests/${id}/start`, {
        headers: { Origin: origin }, data: { acknowledged: true },
      });
      expect((await rejectStart.json()).error.code).toBe("CAMERA_REQUIRED");
      await page.evaluate(() => {
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = () => {
          navigator.mediaDevices.getUserMedia = getUserMedia;
          return Promise.reject(new DOMException("Test camera denied", "NotAllowedError"));
        };
      });
      await page.getByRole("button", { name: "Share camera", exact: true }).click();
      await expect(page.getByRole("alert").filter({ hasText: /Camera permission is blocked/ })).toBeVisible();
      await expect(start).toBeDisabled();
      await api(page, camera, undefined, "POST");
      expect((await api<{ state: string }>(page, camera, undefined, "PUT")).state).toBe("waiting");

      await page.getByRole("button", { name: "Share camera", exact: true }).click();
      await expect(page.getByText("Camera verified", { exact: true })).toBeVisible({ timeout: 20000 });
      const video = page.getByLabel("Your camera preview");
      const trackId = () => video.evaluate((element: HTMLVideoElement) => (element.srcObject as MediaStream).getVideoTracks()[0].id);
      const preview = await trackId();
      await start.click();
      await expect(question).toHaveCount(1);
      expect(await trackId()).toBe(preview);
      const [{ attempt }] = await api<Array<{ attempt: string }>>(page, "candidate/tests");
      const path = `candidate/attempts/${attempt}`;
      const baseline = await api<{ expiresAt: string; test: { mode: string; randomization: string } }>(page, path);
      expect(baseline.test).toMatchObject({ mode: "one", randomization: "questions_options" });
      const questions = await api<Array<{ id: string; options: Array<{ id: string; text: string }> }>>(page, path + "/questions");
      await expect(question).toContainText(attempt);
      await question.getByRole("radio", { name: "Yes", exact: true }).check();
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await question.dispatchEvent("copy");
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event("visibilitychange"));
        Reflect.deleteProperty(document, "hidden");
      });
      if (await page.evaluate(() => Boolean(document.fullscreenElement))) {
        await page.evaluate(() => document.exitFullscreen());
        await expect.poll(() => sql(`select count(*) from assessment.candidate_activity where attempt_id='${attempt}' and event_type='integrity.fullscreen_exit'`)).toBe("1");
      }

      const other = await browser.newPage();
      try {
        await magicLink(other, email);
        const denied = await page.request.post(`/api/v1/${camera}`, { headers: { Origin: origin } });
        expect((await denied.json()).error.code).toBe("SESSION_CONFLICT");
      } finally { await other.close(); }
      await rejoin(page, email);
      await expect(question).toBeVisible({ timeout: 20000 });

      await page.route(`**/api/v1/${camera}`, (route) => route.request().method() === "PUT" ? route.abort() : route.continue());
      await expect(page.getByRole("heading", { name: "Questions locked", exact: true })).toBeVisible();
      await expect(question).toHaveCount(0);
      await expect.poll(async () => (await page.request.get(`/api/v1/${path}/questions`)).status(), { timeout: 15000 }).toBe(409);
      const blocked = await page.request.put(`/api/v1/${path}/answers/${questions[0].id}`, {
        headers: { Origin: origin }, data: { value: null, version: 2 },
      });
      expect((await blocked.json()).error.code).toBe("CAMERA_REQUIRED");
      const timer = page.getByLabel("Time remaining");
      const remaining = await timer.textContent();
      await expect(timer).not.toHaveText(remaining!);
      await page.unroute(`**/api/v1/${camera}`);
      await expect(question.getByRole("radio", { name: "Yes", exact: true })).toBeChecked({ timeout: 15000 });
      await page.reload();
      await page.getByRole("button", { name: "Resume assessment" }).click();
      await expect(page.getByRole("heading", { name: "Questions locked" })).toBeVisible();
      await page.getByRole("button", { name: "Share camera", exact: true }).click();
      await expect(question.getByRole("radio", { name: "Yes", exact: true })).toBeChecked({ timeout: 15000 });
      expect(await api(page, path + "/questions")).toEqual(questions);
      expect((await api<{ expiresAt: string }>(page, path)).expiresAt).toBe(baseline.expiresAt);

      await page.getByRole("button", { name: "Stop sharing", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Questions locked" })).toBeVisible();
      await page.getByRole("button", { name: "Submit assessment" }).click();
      await expect(page.getByRole("dialog")).toContainText("Only answers saved by the server");
      await expect(page.getByRole("dialog")).toContainText("1 answered");
      await page.getByRole("button", { name: "Confirm submission" }).click();
      await expect(page.getByRole("heading", { name: "Submission confirmed" })).toBeVisible();
      expect(sql(`select result->>'score' from assessment.test_attempts where id='${attempt}'`)).toBe("1");
      expect(sql(`select count(distinct event_type) from assessment.candidate_activity
        where attempt_id='${attempt}' and event_type in ('integrity.copy','integrity.hidden','integrity.camera_lost','integrity.camera_restored') and metadata='{}'`)).toBe("4");
    } finally { await context.close(); }
  });

  test("administrators approve camera accommodations before and during exams and review completed attempts", async ({ browser, browserName }) => {
    test.skip(browserName === "webkit" || !process.env.LIVEKIT_URL, "Requires a synthetic camera and the local video server.");
    const { id } = await makeTest(admin, "one", 2, { requireCamera: true });
    const before = await invitedCandidate(browser, id, "waiver-before", false);
    const during = await invitedCandidate(browser, id, "waiver-during", false);
    const expiry = await invitedCandidate(browser, id, "camera-expiry", false);
    const monitor = admin.getByRole("region", { name: "Individual candidate monitoring" });
    try {
      await admin.getByRole("button", { name: "Live monitoring", exact: true }).click();
      await admin.getByRole("combobox", { name: "Assessment", exact: true }).selectOption(id);
      await expect(admin.getByRole("status").filter({ hasText: /^Live$/ })).toBeVisible({ timeout: 15000 });
      async function approve(suffix: string) {
        await admin.getByRole("button", { name: "Approve accommodation for Candidate " + suffix, exact: true }).click();
        const dialog = admin.getByRole("dialog", { name: "Camera accommodation for Candidate " + suffix });
        await dialog.getByRole("textbox", { name: "Approval reason" }).fill("Synthetic accommodation test");
        await dialog.getByRole("button", { name: "Approve camera accommodation", exact: true }).click();
        await expect(dialog).not.toBeVisible();
      }
      await approve("waiver-before");
      for (const [index, { page }] of [before, during, expiry].entries()) {
        await page.getByRole("button", { name: "View instructions", exact: true }).click();
        await page.getByRole("checkbox", { name: "I have read" }).check();
        if (index === 0) await expect(page.getByText("Camera accommodation approved", { exact: true })).toBeVisible();
        else {
          await page.getByRole("button", { name: "Share camera", exact: true }).click();
          await expect(page.getByText("Camera verified", { exact: true })).toBeVisible({ timeout: 15000 });
        }
        await page.getByRole("button", { name: "Start assessment", exact: true }).click();
        await expect(page.locator("fieldset.exam-question")).toHaveCount(1);
      }
      const [{ attempt }] = await api<Array<{ attempt: string }>>(during.page, "candidate/tests");
      const path = `candidate/attempts/${attempt}`;
      const baseline = await api<{ expiresAt: string }>(during.page, path);
      await during.page.getByRole("button", { name: "Stop sharing", exact: true }).click();
      await expect(during.page.getByRole("heading", { name: "Questions locked" })).toBeVisible();
      const activeReview = await admin.request.put(`/api/v1/admin/attempts/${attempt}/integrity-review`, { headers: { Origin: origin } });
      expect(activeReview.status()).toBe(409);
      await approve("waiver-during");
      await expect(during.page.getByText("Camera accommodation approved", { exact: true })).toBeVisible();
      expect((await api<{ expiresAt: string }>(during.page, path)).expiresAt).toBe(baseline.expiresAt);
      await during.page.getByRole("radio", { name: "Yes", exact: true }).check();
      await expect(during.page.getByText("Saved", { exact: true })).toBeVisible();
      await during.page.getByRole("button", { name: "Submit assessment" }).click();
      await during.page.getByRole("button", { name: "Confirm submission" }).click();
      await expect(during.page.getByRole("heading", { name: "Submission confirmed" })).toBeVisible();
      const candidate = admin.getByRole("button", { name: "Candidate waiver-during", exact: true });
      await expect(candidate).toBeVisible({ timeout: 15000 });
      await candidate.click();
      await expect(monitor.getByRole("heading", { name: "Integrity timeline" })).toBeVisible();
      await expect(monitor.getByText("Camera lost", { exact: false })).toBeVisible();
      await monitor.getByRole("button", { name: "Mark integrity reviewed" }).click();
      await expect(monitor.getByText(/Reviewed ·/)).toBeVisible();
      await api(admin, `admin/attempts/${attempt}/integrity-review`, undefined, "PUT");
      expect(sql(`select count(*) from assessment.audit_logs where entity_id='${attempt}' and action='integrity.reviewed'`)).toBe("1");
      expect(sql(`select count(*) from assessment.audit_logs where action='integrity.camera_accommodation' and
        entity_id in (select id from assessment.test_invitations where test_id='${id}')`)).toBe("2");

      await expiry.page.getByRole("radio", { name: "Yes", exact: true }).check();
      await expect(expiry.page.getByText("Saved", { exact: true })).toBeVisible();
      await expiry.page.getByRole("button", { name: "Stop sharing", exact: true }).click();
      await expect(expiry.page.getByRole("heading", { name: "Questions locked" })).toBeVisible();
      const [{ attempt: expired }] = await api<Array<{ attempt: string }>>(expiry.page, "candidate/tests");
      sql(`update assessment.test_attempts set expires_at=now()-interval '1 second' where id='${expired}'`);
      await expect(expiry.page.getByRole("heading", { name: "Submission confirmed" })).toBeVisible({ timeout: 40000 });
      expect(sql(`select status || ':' || (result->>'score') from assessment.test_attempts where id='${expired}'`)).toBe("expired:1");
    } finally { await Promise.all([before, during, expiry].map(({ context }) => context.close())); }
  });
});

test("start retries remain responsive during finalization and staggered release preserves exam availability", async ({ browser }) => {
  const assessment = await makeTest(admin, "one", 2);
  const first = await startCandidate(browser, assessment.id, "early");
  const transaction = spawn("psql", [database, "-v", "ON_ERROR_STOP=1", "-Atq"], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(transaction, "close");
  try {
    const locked = Promise.race([once(transaction.stdout, "data"), exited.then(() => { throw new Error("Attempt lock closed"); })]);
    transaction.stdin.write(`begin; select 'locked' from assessment.test_attempts where id='${first.attempt}' for update;\n`);
    expect(String((await locked)[0]).trim()).toBe("locked");
    const retry = await first.page.request.post(`/api/v1/candidate/tests/${assessment.id}/start`, {
      headers: { Origin: origin }, data: { acknowledged: true }, timeout: 4000,
    });
    expect(retry.ok(), await retry.text()).toBeTruthy();
    expect((await retry.json()).data.id).toBe(first.attempt);
  } finally {
    transaction.stdin.end("rollback;\n");
    await exited;
  }
  await api(first.page, `candidate/attempts/${first.attempt}/submit`, {});
  await api(admin, `admin/tests/${assessment.id}/publish-results`, {});
  expect((await first.page.request.get(`/api/v1/candidate/results/${first.attempt}`)).status()).toBe(200);
  const late = await startCandidate(browser, assessment.id, "late");
  expect((await late.page.request.get(`/api/v1/candidate/results/${late.attempt}`)).status()).toBe(404);
  await late.context.close();
  await first.context.close();
});

test("monitoring and reports include candidates beyond the first API page", async () => {
  const assessment = await makeTest(admin, "one", 1);
  sql(`insert into assessment.test_invitations(test_id,email,full_name)
    select '${assessment.id}', 'cohort-${tag}-' || n || '@example.test', 'Cohort candidate ' || lpad(n::text,4,'0')
    from generate_series(1,510) n`);
  try {
    const summary = await api<{ pendingInvitations: number }>(admin, "admin/overview");
    expect(summary.pendingInvitations).toBeGreaterThanOrEqual(510);
    await admin.getByRole("button", { name: "Live monitoring", exact: true }).click();
    await admin.getByRole("combobox", { name: "Assessment", exact: true }).selectOption(assessment.id);
    await expect(admin.getByRole("cell", { name: "Cohort candidate 0510", exact: true })).toBeVisible();
    await admin.getByRole("button", { name: "Results", exact: true }).click();
    await expect(admin.getByRole("cell", { name: "Cohort candidate 0510", exact: true })).toBeVisible();
  } finally {
    sql(`delete from assessment.test_invitations where test_id='${assessment.id}' and email like 'cohort-${tag}-%@example.test'`);
  }
});

test("administrators create and publish a 40-question draft from validated imports", async () => {
  const title = "Question management " + tag;
  await admin.getByRole("navigation", { name: "Administration" }).getByRole("button", { name: "Tests", exact: true }).click();
  await admin.getByRole("button", { name: "Create test" }).click();
  await admin.getByLabel("Test name").fill(title);
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByRole("heading", { name: title })).toBeVisible();
  await admin.getByText("Import questions", { exact: true }).click();
  const invalid = Buffer.from("text,type,options,correct\nMissing choice,single,A|B,9");
  await admin.getByLabel("Import file").setInputFiles({ name: "invalid.csv", mimeType: "text/csv", buffer: invalid });
  await admin.getByRole("button", { name: "Validate file" }).click();
  await expect(admin.getByText(/Row 2 ·/)).toBeVisible();
  const { default: writeXlsxFile } = await import("write-excel-file/node");
  const data = await writeXlsxFile([["text", "type", "options", "correct"],
    ...Array.from({ length: 40 }, (_, index) => [`Imported question ${index + 1}`, "single", "A|B|C|D", "2"])]).toBuffer();
  await admin.getByLabel("Import file").setInputFiles({ name: "valid.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: data });
  await admin.getByRole("button", { name: "Validate file" }).click();
  await expect(admin.getByText("40 rows passed validation.")).toBeVisible();
  await admin.getByRole("button", { name: "Import validated rows" }).click();
  await expect(admin.getByText(/40 \/ 40 questions/)).toBeVisible();
  await admin.getByText("Imported question 2", { exact: true }).click();
  await admin.getByRole("button", { name: "Move up", exact: true }).click();
  await expect(admin.locator("ol.list > li").first()).toContainText("Imported question 2");
  await admin.getByRole("button", { name: "Publish test" }).click();
  await expect(admin.locator(".pill").filter({ hasText: "published" })).toBeVisible();
  await expect(admin.getByRole("button", { name: "Add question" })).toHaveCount(0);
  await admin.getByRole("button", { name: "Duplicate test" }).click();
  await expect(admin.getByRole("heading", { name: title + " (copy)" })).toBeVisible();
});

test("bulk invitations deduplicate and revocation survives a previously sent link", async ({ browser }) => {
  const assessment = await makeTest(admin, "all", 1);
  const revokedEmail = `revoked-${tag}@example.test`;
  const csv = Buffer.from(`name,email,employeeId,department\nRevoked applicant,${revokedEmail},R-1,Operations\nOther applicant,other-${tag}@example.test,R-2,Finance`);
  const upload = await admin.request.post("/api/v1/admin/invitations/import", { headers: { Origin: origin }, multipart: {
    testId: assessment.id, file: { name: "invitations.csv", mimeType: "text/csv", buffer: csv },
  } });
  expect(upload.ok(), await upload.text()).toBeTruthy();
  const rows = (await upload.json()).data as { id: string; email: string; queued: boolean }[];
  expect(rows.filter((row) => row.queued)).toHaveLength(2);
  await jobs(admin.request);
  const inbox = await (await admin.request.get(sink + "/inbox?to=" + encodeURIComponent(revokedEmail))).json() as { id: string; text: string }[];
  const webhookKey = process.env.RESEND_WEBHOOK_SECRET;
  if (webhookKey) {
    const event = "msg_" + randomUUID();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({ type: "email.delivered", data: { email_id: inbox[0]?.id } });
    const signature = createHmac("sha256", Buffer.from(webhookKey.replace(/^whsec_/, ""), "base64"))
      .update(event + "." + timestamp + "." + payload).digest("base64");
    const headers = { "svix-id": event, "svix-timestamp": timestamp, "svix-signature": "v1," + signature,
      "content-type": "application/json" };
    const rejected = await admin.request.post("/api/v1/webhooks/resend", { headers: { ...headers, "svix-signature": "v1,bad" }, data: payload });
    expect(rejected.status()).toBe(403);
    for (let attempt = 0; attempt < 2; attempt++) {
      const valid = await admin.request.post("/api/v1/webhooks/resend", { headers, data: payload });
      expect(valid.ok(), await valid.text()).toBeTruthy();
    }
    expect(sql(`select status from assessment.test_invitations where id='${rows[0].id}'`)).toBe("delivered");
    expect(sql(`select count(*) from assessment.notification_logs where event_id='${event}'`)).toBe("1");
  }
  const link = inbox[0]?.text.match(/http:\/\/localhost:3000\/confirm#key=[\w.-]+/)?.[0];
  expect(link).toBeTruthy();
  const duplicate = await api<Array<{ queued: boolean }>>(admin, "admin/invitations", {
    testId: assessment.id, candidates: [{ name: "Revoked applicant", email: revokedEmail.toUpperCase() }],
  });
  expect(duplicate[0].queued).toBe(false);
  await api(admin, "admin/invitations/" + rows[0].id, {}, "DELETE");
  const candidate = await browser.newPage();
  await candidate.goto(link!);
  await candidate.getByRole("button", { name: "Continue to AIASA Assessments" }).click();
  await expect(candidate.getByText("This sign-in link has expired or has already been used.")).toBeVisible();
  await candidate.close();
});

test("question uploads are private and enforce image format", async ({ browser }) => {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMBAf8B9wAAAABJRU5ErkJggg==", "base64");
  const uploaded = await admin.request.post("/api/v1/admin/media", {
    headers: { Origin: origin },
    multipart: { file: { name: "figure.png", mimeType: "image/png", buffer: bytes } },
  });
  expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
  const { url: asset } = (await uploaded.json()).data as { url: string };
  const response = await admin.request.get(asset);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("image/png");
  const guest = await browser.newPage();
  expect((await guest.request.get(asset)).status()).toBe(401);
  await guest.close();
  const invalid = await admin.request.post("/api/v1/admin/media", {
    headers: { Origin: origin },
    multipart: { file: { name: "not-an-image.png", mimeType: "image/png", buffer: Buffer.from("no") } },
  });
  expect(invalid.status()).toBe(422);
});

test("only administrators sign in with a password, and the landing page has no sign-in form", async ({ browser, browserName }) => {
  sql("delete from assessment.login_limits where scope like 'password-%'");
  const service = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const password = "Correct-Horse-" + tag;
  const adminAddress = `password-admin-${tag}@example.test`;
  const candidateAddress = `password-candidate-${tag}@example.test`;
  for (const [address, role] of [[adminAddress, "admin"], [candidateAddress, "candidate"]]) {
    const { data, error } = await service.auth.admin.createUser({ email: address, password, email_confirm: true });
    if (error) throw error;
    sql(`insert into assessment.profiles(id,email,full_name,role) values('${data.user.id}','${address}','Password ${role}','${role}')`);
  }
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Use your invitation link" })).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.goto("/admin-login");
    const email = page.getByRole("textbox", { name: "Email address" });
    const secret = page.getByLabel("Password");
    await email.fill(candidateAddress); await secret.fill(password); await secret.press("Enter");
    await expect(page.locator("p.alert")).toHaveText("Incorrect email or password.");
    await email.fill(adminAddress); await secret.fill("wrong-" + password); await secret.press("Enter");
    await expect(page.locator("p.alert")).toHaveText("Incorrect email or password.");
    await email.fill(adminAddress); await secret.fill(password);
    if (browserName !== "webkit") {
      await email.focus(); await page.keyboard.press("Tab");
      await expect(secret).toBeFocused();
    }
    await secret.press("Enter");
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const attempt = () => page.request.post("/api/v1/auth/password", {
      headers: { Origin: origin }, data: { email: `limit-${tag}@example.test`, password: "wrong" },
    });
    for (let count = 0; count < 10; count++) expect((await attempt()).status()).toBe(401);
    expect((await attempt()).status()).toBe(429);
  } finally { await page.close(); }
});
