"use client";

export class RequestError extends Error {
  constructor(public code: string, public status: number, public details?: unknown) {
    super(({ AUTH_INVALID: "This sign-in link has expired or has already been used.", AUTH_REQUIRED: "Sign in to continue.",
      FORBIDDEN: "Your account does not have access.", SERVICE_NOT_CONFIGURED: "The assessment service is being configured.",
      NOT_FOUND: "This assessment or record is unavailable.", SESSION_CONFLICT: "This attempt is open in a different browser session.",
      STALE: "This record changed. Reload it before making another change.", CLOSED: "The examination has ended.",
      INCOMPLETE: "Check the question count, passing marks and availability before publishing.",
      INVALID: "Check the details and try again.", UNAVAILABLE: "This action is unavailable at the moment.",
      CONFLICT: "This action conflicts with the record’s current status.", INVALID_ROWS: "The file contains invalid rows.",
      CAMERA_UNAVAILABLE: "Live cameras are available while this assessment is open and camera viewing is enabled.",
      CAMERA_REQUIRED: "Reconnect your camera to continue. Your timer keeps running.",
      QUESTION_CLOSED: "The time for that question has ended.",
      RATE_LIMITED: "Too many sign-in attempts. Try again in an hour.",
    } as Record<string, string>)[code] ?? "The request could not be completed. Try again.");
  }
}

let refreshing: Promise<unknown> | undefined;
export async function request<T>(path: string, init: RequestInit = {}, refresh = true): Promise<T> {
  const response = await fetch("/api/v1/" + path, { ...init, cache: "no-store" });
  const result = await response.json().catch(() => null);
  if (response.status === 401 && refresh && (!path.startsWith("auth/") || path === "auth/realtime")) {
    refreshing ??= request("auth/session", { method: "POST" }, false).finally(() => { refreshing = undefined; });
    await refreshing;
    return request<T>(path, init, false);
  }
  if (!response.ok) throw new RequestError(result?.error?.code ?? "SERVER_ERROR", response.status, result?.error?.details);
  return result.data as T;
}

export function send<T>(path: string, body?: unknown, method = "POST") {
  return request<T>(path, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

export async function requestPages<T extends { id: string }>(path: string, pageSize: number) {
  const rows = new Map<string, T>();
  const separator = path.includes("?") ? "&" : "?";
  for (let offset = 0; ; offset += pageSize) {
    const page = await request<T[]>(`${path}${separator}offset=${offset}`);
    for (const row of page) rows.set(row.id, row);
    if (page.length < pageSize) return [...rows.values()];
  }
}

export function message(error: unknown) {
  if (error instanceof RequestError && Array.isArray(error.details) && error.details.length) {
    return error.details.map((issue) => "row" in issue
      ? `Row ${issue.row} · ${typeof issue.fields === "string" ? issue.fields : Object.values(issue.fields).flat().join(", ")}`
      : `${issue.path?.join(".") || "Input"} · ${issue.message}`).join("\n");
  }
  return error instanceof RequestError ? error.message : "Connection lost. Try again when you’re online.";
}

export const dateTime = (value: string | null | undefined, timeZone?: string) => value
  ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(value))
  : "—";

export function zonedInput(value: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}

export function zonedTimestamp(input: string, timeZone: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(input)) throw new RequestError("INVALID", 422);
  const nominal = Date.parse(input + ":00Z");
  try {
    const offsets = [-86400000, 0, 86400000].map((shift) => {
      const reference = nominal + shift;
      return Date.parse(zonedInput(new Date(reference).toISOString(), timeZone) + ":00Z") - reference;
    });
    const matches = [...new Set(offsets)].map((delta) => new Date(nominal - delta).toISOString())
      .filter((value) => zonedInput(value, timeZone) === input);
    if (matches.length === 1) return matches[0];
  } catch { throw new RequestError("INVALID", 422, [{ path: ["timezone"], message: "Enter a valid IANA timezone." }]); }
  throw new RequestError("INVALID", 422, [{ path: ["release time"], message: "Choose an unambiguous time outside the daylight-saving transition." }]);
}
