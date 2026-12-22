import { createHash } from "node:crypto";
import { z } from "zod";
import { answer, activity, configuration, email, invite, question, release, uuid } from "../../../../lib/validation";
import { ApiError, linkSignIn, passwordSignIn, rpc, service, session, setting, signOut, verify } from "../../../../lib/supabase";
import { demoCandidateOrigin, demoEmails, demoRole } from "../../../../lib/demo";
import { cameraAccess, requiredCamera } from "../../../../lib/camera";
import { exportRows, importRows } from "../../../../lib/spreadsheets";
import { processJobs, verifyCron } from "../../../../lib/jobs";
import { readImage, uploadImage } from "../../../../lib/media";
import { acceptDelivery } from "../../../../lib/delivery";
import { readBytes } from "../../../../lib/request-body";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const json = (data: unknown, status = 200) => Response.json({ data }, { status, headers });
// Camera checks poll every few seconds per candidate; answer repeats from memory so they don't all reach the database.
const cameraCache = new Map<string, { until: number; at: number; value: Promise<{ state: string; leaseMs?: number }> }>();
function cachedCamera(key: string, load: () => Promise<{ state: string; leaseMs?: number }>) {
  const now = Date.now();
  const hit = cameraCache.get(key);
  if (hit && hit.until > now) return hit.value.then((v) => v.leaseMs === undefined ? v : { ...v, leaseMs: v.leaseMs - (now - hit.at) });
  if (cameraCache.size > 5000) for (const [k, v] of cameraCache) if (v.until <= now) cameraCache.delete(k);
  const value = load();
  const entry = { until: now + 6000, at: now, value };
  cameraCache.set(key, entry);
  value.then((v) => { entry.until = v.state === "verified" && v.leaseMs ? now + Math.min(20000, v.leaseMs - 3000) : now + 6000; },
    () => { if (cameraCache.get(key) === entry) cameraCache.delete(key); });
  return value;
}
const routes = {
  admin: new Map([
    ["GET overview", "overview"], ["GET tests", "tests"], ["POST tests", "create"], ["GET tests/*", "test"], ["PATCH tests/*", "update"],
    ["DELETE tests/*", "delete"], ["POST tests/*/publish", "publish"], ["POST tests/*/duplicate", "duplicate"],
    ["POST tests/*/archive", "archive"], ["GET tests/*/questions", "questions"], ["POST tests/*/questions", "question_add"],
    ["POST tests/*/questions/reorder", "question_reorder"], ["POST tests/*/import", "question_import"], ["GET tests/*/live", "live"], ["GET tests/*/results", "results"],
    ["POST tests/*/schedule-results", "schedule"], ["DELETE tests/*/schedule-results", "cancel_results"],
    ["POST tests/*/publish-results", "publish_results"], ["GET tests/*/export", "export"],
    ["GET invitations", "invitations"], ["POST invitations", "invite"], ["POST invitations/import", "invite_import"],
    ["DELETE invitations/*", "revoke"], ["POST invitations/*/resend", "resend"], ["POST invitations/*/remind", "remind"],
    ["GET attempts/*", "attempt"], ["GET attempts/*/answers", "answers"], ["GET attempts/*/activity", "activity"],
    ["PUT attempts/*/integrity-review", "integrity_review"], ["PUT invitations/*/camera-accommodation", "camera_accommodation"],
    ["POST tests/*/camera", "camera"],
    ["GET question-bank", "bank"], ["POST question-bank", "bank_save"], ["PATCH question-bank/*", "bank_save"],
    ["DELETE question-bank/*", "bank_delete"], ["PATCH questions/*", "question_replace"], ["DELETE questions/*", "question_delete"],
    ["GET audit", "audit"], ["GET administrators", "administrators"], ["PUT administrators/*", "administrator"],
  ]),
  candidate: new Map([
    ["GET tests", "tests"], ["GET tests/*/instructions", "instructions"], ["POST tests/*/start", "start"],
    ["GET attempts/*", "resume"], ["GET attempts/*/questions", "questions"], ["PUT attempts/*/answers/*", "answer"],
    ["POST attempts/*/submit", "submit"], ["POST attempts/*/activity", "activity"], ["GET results", "results"],
    ["GET results/*", "result"], ["POST attempts/*/camera", "camera"],
    ["GET tests/*/camera", "camera_state"], ["POST tests/*/camera", "camera_join"],
    ["PUT tests/*/camera", "camera_check"], ["DELETE tests/*/camera", "camera_stop"],
  ]),
};

async function body(request: Request) {
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) throw new ApiError("INVALID_CONTENT_TYPE", 415);
  const raw = await readBytes(request, 512_000);
  try { return JSON.parse(raw.toString("utf8")) as unknown; }
  catch { throw new ApiError("INVALID_JSON", 400); }
}

async function file(request: Request, maxBytes = 560_000) {
  const contentType = request.headers.get("Content-Type");
  if (!contentType?.startsWith("multipart/form-data")) throw new ApiError("INVALID_CONTENT_TYPE", 415);
  const bytes = await readBytes(request, maxBytes);
  let data: FormData;
  try { data = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData(); }
  catch { throw new ApiError("INVALID_FILE", 422); }
  const upload = data.get("file");
  if (!(upload instanceof File)) throw new ApiError("INVALID_FILE", 422);
  return { data, upload };
}

const offset = z.coerce.number().int().min(0).max(1_000_000);
type Params = { params: Promise<{ path: string[] }> };

type ReportRow = {
  name: string; employeeId: string | null; department: string | null; title: string;
  startedAt: string | null; submittedAt: string | null; attemptStatus: string | null; status: string;
  result: null | { total: number; score: number; percentage: number; correct: number; incorrect: number; unanswered: number; passed: boolean };
  flags: null | { away: number; fullscreen: number; copy: number; camera: number; decoy: number };
};
async function report(actor: string, target: string, format: string) {
  if (!["csv", "xlsx"].includes(format)) throw new ApiError("INVALID_FORMAT", 422);
  const heading = ["Candidate name", "Employee ID", "Department", "Test name", "Started at", "Submitted at",
    "Time taken (seconds)", "Total marks", "Marks obtained", "Percentage", "Correct", "Incorrect", "Unanswered", "Passed", "Status",
    "Left exam window", "Fullscreen exits", "Copy attempts", "Camera drops", "Decoy answers"];
  const rows: Array<Array<string | number | boolean | null>> = [heading];
  for (let page = 0; ; page += 500) {
    const response = await rpc<ReportRow[]>("admin", { actor, action: "results", target, payload: { offset: page } });
    for (const r of response) rows.push([r.name, r.employeeId, r.department, r.title, r.startedAt, r.submittedAt,
      r.startedAt && r.submittedAt ? Math.round((Date.parse(r.submittedAt) - Date.parse(r.startedAt)) / 1000) : null,
      r.result?.total ?? null, r.result?.score ?? null, r.result?.percentage ?? null, r.result?.correct ?? null,
      r.result?.incorrect ?? null, r.result?.unanswered ?? null, r.result?.passed ?? null, r.attemptStatus ?? r.status,
      r.flags?.away ?? null, r.flags?.fullscreen ?? null, r.flags?.copy ?? null, r.flags?.camera ?? null, r.flags?.decoy ?? null]);
    if (response.length < 500) break;
  }
  return exportRows(rows, format);
}

async function handle(request: Request, { params }: Params): Promise<Response> {
  try {
    const { path: [area, ...segments] } = await params;
    const endpoint = segments.join("/");
    const method = request.method;
    const url = new URL(request.url);
    if (area === "jobs" && endpoint === "process" && method === "POST") {
      verifyCron(request.headers.get("Authorization"));
      return json(await processJobs());
    }
    if (area === "webhooks" && endpoint === "resend" && method === "POST") return json(await acceptDelivery(request));
    const demo = demoRole(request.headers.get("host"));
    const origin = demo === "candidate" ? demoCandidateOrigin : new URL(setting("APP_ORIGIN")).origin;
    if (method !== "GET" && request.headers.get("Origin") !== origin)
      throw new ApiError("BAD_ORIGIN", 403);
    if (area === "media" && method === "GET" && segments.length === 1) {
      const { profile, device } = await session();
      return await readImage(profile.id, uuid.parse(segments[0]), device);
    }
    if (area === "admin" && endpoint === "media" && method === "POST") {
      if ((await session()).profile.role !== "admin") throw new ApiError("FORBIDDEN", 403);
      return json(await uploadImage((await file(request, 2_020_000)).upload), 201);
    }
    if (area === "auth") {
      if (endpoint === "demo" && method === "POST" && demo) {
        const link = await service<{ hashed_token?: string; properties?: { hashed_token?: string } }>(
          "/auth/v1/admin/generate_link", { type: "magiclink", email: demoEmails[demo] },
        );
        const token = link.hashed_token ?? link.properties?.hashed_token;
        if (!token) throw new ApiError("AUTH_INVALID", 401);
        return json(await verify(token));
      }
      if (endpoint === "request-link" && method === "POST") {
        const target = z.object({ email }).parse(await body(request));
        const trustedHeader = process.env.TRUSTED_CLIENT_IP_HEADER;
        const ip = trustedHeader ? request.headers.get(trustedHeader)?.split(",")[0]?.trim() ?? "unknown" : "unknown";
        const source = createHash("sha256").update(ip + ":" + setting("CRON_SECRET")).digest("hex");
        await rpc("signin", { target: target.email, source });
        return json({ accepted: true }, 202);
      }
      if (endpoint === "password" && method === "POST") {
        const input = z.object({ email, password: z.string().min(1).max(200) }).parse(await body(request));
        const trustedHeader = process.env.TRUSTED_CLIENT_IP_HEADER;
        const ip = trustedHeader ? request.headers.get(trustedHeader)?.split(",")[0]?.trim() ?? "unknown" : "unknown";
        const source = createHash("sha256").update(ip + ":" + setting("CRON_SECRET")).digest("hex");
        if (!await rpc<boolean>("password_attempt", { target: input.email, source })) throw new ApiError("RATE_LIMITED", 429);
        return json(await passwordSignIn(input.email, input.password));
      }
      if (endpoint === "callback" && method === "GET") {
        return new Response(null, { status: 303, headers: { ...headers, Location: "/confirm" } });
      }
      if (endpoint === "callback" && method === "POST") {
        const input = z.union([z.object({ key: z.string().min(16).max(600).regex(/^[a-zA-Z0-9_.-]+$/) }),
          z.object({ token: z.string().min(16).max(512).regex(/^[a-zA-Z0-9_-]+$/) })]).parse(await body(request));
        return json("key" in input ? await linkSignIn(input.key) : await verify(input.token));
      }
      if (endpoint === "session" && method === "GET") return json((await session()).profile);
      if (endpoint === "session" && method === "POST") return json((await session(true)).profile);
      if (endpoint === "logout" && method === "POST") { await signOut(); return json({ ok: true }); }
      if (endpoint === "realtime" && method === "GET") {
        const account = await session();
        if (account.profile.role !== "admin") throw new ApiError("FORBIDDEN", 403);
        return json({ token: account.access, url: setting("SUPABASE_URL"), key: setting("SUPABASE_PUBLISHABLE_KEY") });
      }
      throw new ApiError("NOT_FOUND", 404);
    }
    if (area !== "admin" && area !== "candidate") throw new ApiError("NOT_FOUND", 404);
    const action = routes[area].get(method + " " + segments.map((segment) => uuid.safeParse(segment).success ? "*" : segment).join("/"));
    if (!action) throw new ApiError("NOT_FOUND", 404);
    if (area === "candidate" && (action === "camera_state" || action === "camera_check")) {
      const key = createHash("sha256").update(method + " " + endpoint + " " + (request.headers.get("cookie") ?? "")).digest("hex");
      return json(await cachedCamera(key, async () => {
        const { profile, device } = await session(false, true);
        if (profile.role !== area) throw new ApiError("FORBIDDEN", 403);
        return requiredCamera(profile.id, device, uuid.parse(segments[1]), action === "camera_state" ? "state" : "check") as Promise<{ state: string; leaseMs?: number }>;
      }));
    }
    const { profile, device } = await session(false, area === "candidate");
    if (profile.role !== area) throw new ApiError("FORBIDDEN", 403);
    if (action === "camera") return json(await cameraAccess(profile.id, device, area, uuid.parse(segments[1])));
    const base = { actor: profile.id, action, target: segments[1] && uuid.safeParse(segments[1]).success ? segments[1] : null };
    let target = base.target;
    let payload: unknown = { offset: offset.parse(url.searchParams.get("offset") ?? "0") };
    if (area === "candidate") {
      if (action === "camera_state" || action === "camera_join" || action === "camera_check" || action === "camera_stop")
        return json(await requiredCamera(profile.id, device, uuid.parse(target), action === "camera_state" ? "state"
          : action === "camera_join" ? "join" : action === "camera_check" ? "check" : "stop"));
      if (action === "results") return json(await rpc("results", { actor: profile.id }));
      if (action === "start") payload = z.object({ acknowledged: z.literal(true) }).parse(await body(request));
      if (action === "activity") payload = activity.parse(await body(request));
      if (action === "answer") payload = { ...answer.parse(await body(request)), questionId: uuid.parse(segments[3]) };
      return json(await rpc("candidate", { ...base, device, payload }));
    }
    if (action === "create") payload = configuration.parse(await body(request));
    if (action === "update") payload = z.object({ configuration, revision: z.number().int().positive() }).parse(await body(request));
    if (action === "question_add" || action === "bank_save") payload = question.parse(await body(request));
    if (action === "question_replace") {
      const update = z.object({ testId: uuid, question, position: z.number().int().min(0).max(200) }).parse(await body(request));
      target = update.testId;
      payload = { id: base.target, question: update.question, position: update.position };
    }
    if (action === "question_delete") {
      target = uuid.parse(url.searchParams.get("testId"));
      payload = { id: base.target };
    }
    if (action === "question_reorder") payload = z.object({ ids: z.array(uuid).min(1).max(200) }).parse(await body(request));
    if (action === "schedule") payload = release.parse(await body(request));
    if (action === "administrator") payload = z.object({ enabled: z.boolean(), name: z.string().trim().min(1).max(150).optional() }).parse(await body(request));
    if (action === "camera_accommodation") payload = z.object({ reason: z.string().trim().min(1).max(200) }).parse(await body(request));
    if (action === "activity") payload = { ...(payload as { offset: number }), integrity: url.searchParams.get("integrity") === "true" };
    if (action === "invitations") target = uuid.parse(url.searchParams.get("testId"));
    if (action === "invite") {
      const input = z.object({ testId: uuid, candidates: z.array(invite).min(1).max(500) }).parse(await body(request));
      if (new Set(input.candidates.map((candidate) => candidate.email)).size !== input.candidates.length)
        throw new ApiError("DUPLICATE_EMAILS", 422);
      target = input.testId;
      payload = input.candidates;
    }
    if (action === "invite_import" || action === "question_import") {
      const { data, upload } = await file(request);
      if (action === "invite_import") target = uuid.parse(data.get("testId"));
      payload = await importRows(upload, action === "invite_import" ? "invitations" : "questions");
      if (data.get("preview") === "true") return json(payload);
    }
    if (action === "export") return await report(profile.id, uuid.parse(target), url.searchParams.get("format") ?? "csv");
    return json(await rpc("admin", { ...base, target, action: action === "invite_import" ? "invite" : action, payload }));
  } catch (error) {
    if (error instanceof z.ZodError) return Response.json({ error: { code: "INVALID", details: error.issues } }, { status: 422, headers });
    if (error instanceof ApiError) return Response.json({ error: { code: error.code, details: error.details } }, { status: error.status, headers });
    console.error(error instanceof Error ? error.name : "Unknown request error");
    return Response.json({ error: { code: "SERVER_ERROR" } }, { status: 500, headers });
  }
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
