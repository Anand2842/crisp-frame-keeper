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

const { invitationKey, linkSignIn } = await import("../lib/supabase");

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const path = new URL(url).pathname + new URL(url).search;
    calls.push(path);
    if (path.endsWith("/generate_link")) return Response.json({ hashed_token: "hashed-token-value" });
    if (path.endsWith("/verify")) return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600,
      user: { id: "u1", email: "candidate@example.test", email_confirmed_at: "2026-12-20" } });
    if (path.endsWith("assessment_identity")) return Response.json({ id: "u1", role: "candidate", email: "candidate@example.test" });
    return Response.json({});
  }));
});

test("the same invitation link signs in every time, on one device identity, and ends other sessions", async () => {
  const key = invitationKey("Candidate@Example.test");
  expect(key).toBe(invitationKey("candidate@example.test"));
  await linkSignIn(key);
  const firstDevice = calls.find((call) => call.startsWith("cookie:assessment_device="));
  await linkSignIn(key);
  const devices = calls.filter((call) => call.startsWith("cookie:assessment_device="));
  expect(devices).toEqual([firstDevice, firstDevice]);
  expect(firstDevice).toMatch(/=[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
  expect(calls.filter((call) => call === "/auth/v1/logout?scope=others")).toHaveLength(2);
});

test("a tampered or forged link is refused before any account is touched", async () => {
  const key = invitationKey("candidate@example.test");
  const forged = Buffer.from("someone@example.test").toString("base64url") + "." + key.split(".")[1];
  await expect(linkSignIn(forged)).rejects.toMatchObject({ code: "AUTH_INVALID" });
  await expect(linkSignIn(key.slice(0, -2) + "AA")).rejects.toMatchObject({ code: "AUTH_INVALID" });
  expect(calls).toEqual([]);
});
