import { cookies } from "next/headers";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export type Profile = {
  id: string; role: "admin" | "candidate"; full_name: string; email: string;
  employee_id: string | null; department: string | null; designation: string | null;
};
type AuthTokens = { access_token: string; refresh_token: string; expires_in: number };
type AuthUser = { id: string; email?: string; email_confirmed_at?: string };

export class ApiError extends Error {
  constructor(public code: string, public status: number, public details?: unknown) { super(code); }
}

export function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new ApiError("SERVICE_NOT_CONFIGURED", 503);
  return value;
}

async function request<T>(path: string, key: string, init: RequestInit, bearer?: string): Promise<T> {
  const url = setting("SUPABASE_URL").replace(/\/$/, "");
  const headers = new Headers(init.headers);
  headers.set("apikey", key);
  headers.set("Content-Type", "application/json");
  if (bearer || !key.startsWith("sb_")) headers.set("Authorization", `Bearer ${bearer ?? key}`);
  const timeout = AbortSignal.timeout(10000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetch(url + path, { ...init, headers, cache: "no-store", signal });
  const raw = await response.text();
  let result: unknown;
  try { result = raw ? JSON.parse(raw) : null; } catch { throw new ApiError("UPSTREAM_ERROR", 502); }
  if (!response.ok) {
    if (path.startsWith("/auth/") && [400, 401, 403, 404, 422].includes(response.status))
      throw new ApiError("AUTH_INVALID", 401);
    console.error("Supabase request failed", path, response.status, (result as { code?: string })?.code);
    throw new ApiError("UPSTREAM_ERROR", 502);
  }
  return result as T;
}

export function auth<T>(path: string, body?: unknown, bearer?: string) {
  return request<T>("/auth/v1/" + path, setting("SUPABASE_PUBLISHABLE_KEY"),
    body === undefined ? { method: "GET" } : { method: "POST", body: JSON.stringify(body) }, bearer);
}

export function service<T>(path: string, body: unknown, signal?: AbortSignal) {
  return request<T>(path, setting("SUPABASE_SERVICE_ROLE_KEY"), { method: "POST", body: JSON.stringify(body), signal });
}

export async function rpc<T>(operation: string, payload: unknown, signal?: AbortSignal) {
  const result = await service<T & { error?: string }>("/rest/v1/rpc/assessment_" + operation, payload, signal);
  if (result?.error) {
    const code = result.error;
    throw new ApiError(code, ({ FORBIDDEN: 403, NOT_FOUND: 404, INVALID: 422, INCOMPLETE: 422 } as Record<string, number>)[code] ?? 409, result);
  }
  return result;
}

const names = { access: "assessment_access", refresh: "assessment_refresh", device: "assessment_device" };
function cookieOptions() {
  const origin = new URL(setting("APP_ORIGIN"));
  const loopback = origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (origin.protocol !== "https:" && !loopback) throw new ApiError("SERVICE_NOT_CONFIGURED", 503);
  return { path: "/", httpOnly: true, sameSite: "lax", secure: !loopback } as const;
}
const candidateIdentity = new Map<string, { profile: Profile; until: number }>();

function cacheCandidate(token: string, profile: Profile) {
  if (profile.role !== "candidate") return;
  const encoded = token.split(".")[1];
  if (!encoded) return;
  try {
    const { exp } = JSON.parse(Buffer.from(encoded, "base64url").toString()) as { exp: number };
    if (!Number.isFinite(exp)) return;
    candidateIdentity.delete(token);
    if (candidateIdentity.size >= 1500) candidateIdentity.delete(candidateIdentity.keys().next().value!);
    candidateIdentity.set(token, { profile, until: Math.min(exp * 1000, Date.now() + 30_000) });
  } catch {
    // Auth still verifies uncacheable tokens at the provider.
  }
}

async function setTokens(tokens: AuthTokens) {
  const jar = await cookies();
  jar.set(names.access, tokens.access_token, { ...cookieOptions(), maxAge: tokens.expires_in });
  jar.set(names.refresh, tokens.refresh_token, { ...cookieOptions(), maxAge: 60 * 60 * 24 * 7 });
}

export async function session(allowRefresh = false, candidateOnly = false) {
  const jar = await cookies();
  let access = jar.get(names.access)?.value;
  const device = jar.get(names.device)?.value;
  if (!device || !/^[a-f0-9-]{36}$/.test(device)) throw new ApiError("AUTH_REQUIRED", 401);
  // Candidate RPCs still check the current account, attempt ownership, and browser session on every request.
  if (candidateOnly && access) {
    const cached = candidateIdentity.get(access);
    if (cached && cached.until > Date.now()) return { access, profile: cached.profile, device };
  }
  // Candidates signed in by invitation link carry a session signed by this server (see linkSignIn).
  if (access?.startsWith("cs.")) {
    const claims = linkClaims(access);
    if (!claims) throw new ApiError("AUTH_REQUIRED", 401);
    // Candidate RPCs check the account themselves, so exam requests need no separate lookup.
    if (candidateOnly) return { access, device, profile: { id: claims.sub, role: "candidate", email: claims.email } as Profile };
    const profile = await rpc<Profile | null>("identity", { actor: claims.sub, verified_email: claims.email });
    if (!profile) throw new ApiError("FORBIDDEN", 403);
    return { access, profile, device };
  }
  let user = access ? await auth<AuthUser>("user", undefined, access).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) return undefined;
    throw error;
  }) : undefined;
  const refresh = jar.get(names.refresh)?.value;
  if (!user && refresh && allowRefresh) {
    const tokens = await auth<AuthTokens>("token?grant_type=refresh_token", { refresh_token: refresh });
    await setTokens(tokens);
    access = tokens.access_token;
    user = await auth<AuthUser>("user", undefined, access);
  }
  if (!access || !user?.email || !user.email_confirmed_at) throw new ApiError("AUTH_REQUIRED", 401);
  const profile = await rpc<Profile | null>("identity", { actor: user.id, verified_email: user.email.toLowerCase() });
  if (!profile) throw new ApiError("FORBIDDEN", 403);
  cacheCandidate(access, profile);
  return { access, profile, device };
}

export async function verify(token: string) {
  return establish(await auth<AuthTokens & { user: AuthUser }>("verify", { token_hash: token, type: "email" }));
}

// A candidate's invitation link carries a key signed for their email, so the same link works every time.
// The server's attempt rules still apply: the deadline never moves, and a submitted exam stays closed.
function sign(purpose: string, email: string) {
  return createHmac("sha256", Buffer.from(setting("EMAIL_JOB_KEY"), "base64")).update(purpose + ":" + email).digest();
}
export function invitationKey(email: string) {
  const address = email.toLowerCase();
  return Buffer.from(address).toString("base64url") + "." + sign("invitation", address).toString("base64url");
}
function linkClaims(access: string) {
  const [, encoded, signature] = access.split(".");
  const expected = sign("session", encoded ?? "");
  const given = Buffer.from(signature ?? "", "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as { sub: string; email: string; exp: number };
  return claims.exp * 1000 > Date.now() ? claims : null;
}
export async function linkSignIn(key: string) {
  const [encoded, signature] = key.split(".");
  const email = Buffer.from(encoded ?? "", "base64url").toString("utf8");
  const expected = sign("invitation", email);
  const given = Buffer.from(signature ?? "", "base64url");
  if (!email.includes("@") || given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new ApiError("AUTH_INVALID", 401);
  const jar = await cookies();
  const address = email.toLowerCase();
  // Each browser has its own device identity, and the newest one takes over a running exam. Signing in again keeps it.
  const access = jar.get(names.access)?.value;
  const known = access?.startsWith("cs.") && linkClaims(access)?.email === address ? jar.get(names.device)?.value : undefined;
  const device = known ?? randomUUID();
  let profile = await rpc<Profile | null>("link_signin", { target_email: address, device });
  if (!profile) {
    // First sign-in: create the account. Supabase's own link verification is rate limited per server address, so it is not used.
    const link = await service<AuthUser & { user?: AuthUser }>("/auth/v1/admin/generate_link", { type: "magiclink", email: address });
    const userId = link.user?.id ?? link.id;
    if (!userId || !await rpc<Profile | null>("identity", { actor: userId, verified_email: address })) throw new ApiError("AUTH_INVALID", 401);
    profile = await rpc<Profile | null>("link_signin", { target_email: address, device });
  }
  if (!profile) throw new ApiError("AUTH_INVALID", 401);
  const lifetime = 60 * 60 * 6;
  const claims = Buffer.from(JSON.stringify({ sub: profile.id, email: address, exp: Math.floor(Date.now() / 1000) + lifetime })).toString("base64url");
  jar.set(names.device, device, { ...cookieOptions(), maxAge: 60 * 60 * 24 * 7 });
  jar.set(names.access, "cs." + claims + "." + sign("session", claims).toString("base64url"), { ...cookieOptions(), maxAge: lifetime });
  jar.set(names.refresh, "", { ...cookieOptions(), maxAge: 0 });
  return profile;
}

// Email and password sign-in is for administrators only; candidates sign in with their invitation link.
export async function passwordSignIn(email: string, password: string) {
  const tokens = await auth<AuthTokens & { user: AuthUser }>("token?grant_type=password", { email, password });
  return establish(tokens, true);
}

async function establish(tokens: AuthTokens & { user: AuthUser }, adminOnly = false, device?: string) {
  const user = tokens.user;
  if (!user?.email || !user.email_confirmed_at) throw new ApiError("AUTH_INVALID", 401);
  const profile = await rpc<Profile | null>("identity", { actor: user.id, verified_email: user.email.toLowerCase() });
  if (!profile || adminOnly && profile.role !== "admin") {
    await auth("logout?scope=local", {}, tokens.access_token).catch(() => undefined);
    throw new ApiError("AUTH_INVALID", 401);
  }
  await rpc("record_login", { actor: user.id });
  const jar = await cookies();
  if (device || !jar.get(names.device))
    jar.set(names.device, device ?? randomUUID(), { ...cookieOptions(), maxAge: 60 * 60 * 24 * 7 });
  await setTokens(tokens);
  return profile;
}

export async function signOut() {
  const jar = await cookies();
  const bearer = jar.get(names.access)?.value;
  if (bearer) {
    candidateIdentity.delete(bearer);
    await auth("logout?scope=local", {}, bearer).catch(() => undefined);
  }
  for (const name of [names.access, names.refresh]) jar.set(name, "", { ...cookieOptions(), maxAge: 0 });
}
