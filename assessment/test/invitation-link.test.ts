import { beforeEach, expect, test, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("next/headers", () => {
  const jar = new Map<string, string>();
  return { cookies: async () => ({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined,
    set: (name: string, value: string) => { jar.set(name, value); calls.push("cookie:" + name + "=" + value); } }) };
});
process.env.EMAIL_JOB_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.SUPABASE_URL = "https://db.example.test";
process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test";
process.env.APP_ORIGIN = "https://exam.example.test";

const { invitationKey, linkSignIn, session } = await import("../lib/supabase");

let known = true;
beforeEach(async () => {
  calls.length = 0;
  known = true;
  const { cookies } = await import("next/headers");
  const jar = await cookies();
  for (const name of ["assessment_access", "assessment_device"]) jar.set(name, "");
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const path = new URL(url).pathname + new URL(url).search;
    calls.push(path);
    const profile = { id: "u1", role: "candidate", email: "candidate@example.test" };
    if (path.endsWith("/generate_link")) return Response.json({ id: "u1", email: "candidate@example.test" });
    if (path.endsWith("assessment_identity")) { known = true; return Response.json(profile); }
    if (path.endsWith("assessment_link_signin")) return Response.json(known ? profile : null);
    return Response.json({});
  }));
});
const requests = () => calls.filter((call) => call.startsWith("/"));
const devices = () => calls.filter((call) => call.startsWith("cookie:assessment_device=") && !call.endsWith("="));

test("a returning candidate signs in with one database call and keeps this browser's device", async () => {
  const key = invitationKey("Candidate@Example.test");
  expect(key).toBe(invitationKey("candidate@example.test"));
  await linkSignIn(key);
  await linkSignIn(key);
  expect(requests()).toEqual(["/rest/v1/rpc/assessment_link_signin", "/rest/v1/rpc/assessment_link_signin"]);
  expect(devices()).toHaveLength(2);
  expect(devices()[0]).toBe(devices()[1]);
  calls.length = 0;
  await expect(session(false, true)).resolves.toMatchObject({ profile: { id: "u1", role: "candidate" } });
  expect(requests()).toEqual([]);
});

test("another browser gets a different device, so it can take over the exam", async () => {
  const { cookies } = await import("next/headers");
  await linkSignIn(invitationKey("candidate@example.test"));
  const jar = await cookies();
  jar.set("assessment_access", "");
  await linkSignIn(invitationKey("candidate@example.test"));
  expect(devices()).toHaveLength(2);
  expect(devices()[0]).not.toBe(devices()[1]);
});

test("a first sign-in creates the account without Supabase's rate-limited verification", async () => {
  known = false;
  await linkSignIn(invitationKey("candidate@example.test"));
  expect(requests()).toEqual(["/rest/v1/rpc/assessment_link_signin", "/auth/v1/admin/generate_link",
    "/rest/v1/rpc/assessment_identity", "/rest/v1/rpc/assessment_link_signin"]);
});

test("a server-signed session that was altered is refused", async () => {
  await linkSignIn(invitationKey("candidate@example.test"));
  const { cookies } = await import("next/headers");
  const jar = await cookies();
  const [, encoded, signature] = jar.get("assessment_access")!.value.split(".");
  const altered = Buffer.from(JSON.stringify({ sub: "u2", email: "other@example.test", exp: 9e9 })).toString("base64url");
  jar.set("assessment_access", "cs." + altered + "." + signature);
  await expect(session()).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  jar.set("assessment_access", "cs." + encoded + "." + signature);
});

test("a tampered or forged link is refused before any account is touched", async () => {
  const key = invitationKey("candidate@example.test");
  const forged = Buffer.from("someone@example.test").toString("base64url") + "." + key.split(".")[1];
  calls.length = 0;
  await expect(linkSignIn(forged)).rejects.toMatchObject({ code: "AUTH_INVALID" });
  await expect(linkSignIn(key.slice(0, -2) + "AA")).rejects.toMatchObject({ code: "AUTH_INVALID" });
  expect(calls).toEqual([]);
});
