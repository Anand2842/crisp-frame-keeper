import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError, rpc, service, setting } from "./supabase";
import { renderEmail } from "./email";

type Job = {
  id: string; kind: "invitation" | "resend" | "reminder" | "submission" | "results" | "signin";
  recipient: string; attempts: number; context: { title?: string; sealedLink?: string };
};

export function verifyCron(header: string | null) {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  if (!timingSafeEqual(hash(header ?? ""), hash("Bearer " + setting("CRON_SECRET"))))
    throw new ApiError("FORBIDDEN", 403);
}

function key() {
  const secret = Buffer.from(setting("EMAIL_JOB_KEY"), "base64");
  if (secret.length !== 32) throw new ApiError("SERVICE_NOT_CONFIGURED", 503);
  return secret;
}
function seal(text: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64url");
}
function unseal(text: string) {
  const encoded = Buffer.from(text, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", key(), encoded.subarray(0, 12));
  cipher.setAuthTag(encoded.subarray(12, 28));
  return Buffer.concat([cipher.update(encoded.subarray(28)), cipher.final()]).toString("utf8");
}

const templates = {
  invitation: ["Assessment invitation", "You’ve been invited to take {title}. Open your secure link to sign in."],
  resend: ["New assessment invitation", "Use this secure sign-in link to access {title}."],
  reminder: ["Assessment reminder", "Open your secure sign-in link to check the availability of {title}."],
  signin: ["Your secure sign-in link", "Open the secure link to sign in to the assessment platform."],
  submission: ["Assessment submission received", "Your submission for {title} has been recorded."],
  results: ["Your assessment results are available", "Sign in to see your published results for {title}."],
} as const;

async function deliver(job: Job, signal: AbortSignal) {
  const origin = setting("APP_ORIGIN");
  const signIn = ["invitation", "resend", "reminder", "signin"].includes(job.kind);
  let url = origin;
  if (signIn) {
    if (job.context.sealedLink) url = unseal(job.context.sealedLink);
    else {
      const response = await service<{ hashed_token?: string; properties?: { hashed_token?: string } }>("/auth/v1/admin/generate_link",
        { type: "magiclink", email: job.recipient }, signal);
      const token = response.hashed_token ?? response.properties?.hashed_token;
      if (!token) throw new ApiError("AUTH_LINK_ERROR", 502);
      url = origin + "/confirm#token=" + encodeURIComponent(token);
      if (!await rpc<boolean>("job_status", { job: job.id, lease: job.attempts, delivery: null,
        failure: null, saved_context: { ...job.context, sealedLink: seal(url) } }, signal)) return;
    }
  }
  const [defaultSubject, defaultBody] = templates[job.kind];
  const envName = "EMAIL_" + job.kind.toUpperCase();
  const subject = process.env[envName + "_SUBJECT"] || defaultSubject;
  const body = (process.env[envName + "_BODY"] || defaultBody).replaceAll("{title}", job.context.title ?? "your assessment");
  const local = new URL(origin).hostname === "localhost" && process.env.RESEND_TEST_ENDPOINT;
  const endpoint = local ? new URL(local) : new URL("https://api.resend.com/emails");
  if (local && endpoint.hostname !== "127.0.0.1") throw new ApiError("SERVICE_NOT_CONFIGURED", 503);
  const response = await fetch(endpoint, {
    method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), headers: {
      "Authorization": "Bearer " + setting("RESEND_API_KEY"), "Content-Type": "application/json",
      "Idempotency-Key": job.id,
    }, body: JSON.stringify({ from: setting("RESEND_FROM"), to: [job.recipient], subject, text: body + "\n\n" + url,
      html: renderEmail({ kind: job.kind, subject, body, url, origin: new URL(origin).origin }) }),
  });
  if (!response.ok) throw new ApiError("RESEND_HTTP_" + response.status, 502);
  const data = await response.json() as { id?: string };
  if (!data.id) throw new ApiError("RESEND_RESPONSE_INVALID", 502);
  await rpc("job_status", { job: job.id, lease: job.attempts, delivery: data.id, failure: null }, signal);
}

export async function processJobs() {
  // Leave time to return before the function and Cron HTTP request time out.
  const budget = AbortSignal.timeout(50_000);
  await rpc("maintenance", {}, budget);
  let processed = 0;
  let failures = 0;
  while (processed < 16 && !budget.aborted) {
    const [job] = await rpc<Job[]>("jobs", { batch_size: 1 }, budget);
    if (!job) break;
    processed++;
    try { await deliver(job, budget); }
    catch (error) {
      failures++;
      if (budget.aborted) break;
      const failure = error instanceof ApiError ? error.code : "DELIVERY_FAILED";
      await rpc("job_status", { job: job.id, lease: job.attempts, delivery: null, failure }, budget);
    }
  }
  return { processed, failures };
}
