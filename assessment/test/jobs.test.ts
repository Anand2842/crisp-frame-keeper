import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { processJobs } from "../lib/jobs";
const db = vi.hoisted(() => vi.fn<(operation: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>>());

vi.mock("../lib/supabase", () => ({
  ApiError: class extends Error { constructor(readonly code: string) { super(code); } },
  rpc: db,
  service: vi.fn(),
  setting: (name: string) => ({
    APP_ORIGIN: "https://aptitude.example.test",
    RESEND_API_KEY: "test",
    RESEND_FROM: "Aptitude <sender@example.test>",
  } as Record<string, string>)[name],
}));

const job = (id: string) => ({ id, kind: "submission", recipient: "candidate@example.test", attempts: 1, context: {} });
beforeEach(() => db.mockReset());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("claims the next notification after recording the previous delivery", async () => {
  const queued = [job("first"), job("second")];
  const actions: string[] = [];
  db.mockImplementation(async (operation, payload) => {
    if (operation === "jobs") {
      expect(payload).toEqual({ batch_size: 1 });
      const next = queued.shift();
      if (!next) return [];
      actions.push("claim:" + next.id);
      return [next];
    }
    if (operation === "job_status") actions.push("record:" + (payload as { job: string }).job);
  });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "provider-message" })));
  expect(await processJobs()).toEqual({ processed: 2, failures: 0 });
  expect(actions).toEqual(["claim:first", "record:first", "claim:second", "record:second"]);
});

test("the worker deadline leaves later notifications available for other workers", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  db.mockImplementation(async (operation) => operation === "jobs" ? [job("first")] : undefined);
  vi.stubGlobal("fetch", vi.fn(async (_url, options: RequestInit) => {
    deadline.abort();
    expect(options.signal?.aborted).toBe(true);
    throw options.signal?.reason;
  }));
  expect(await processJobs()).toEqual({ processed: 1, failures: 1 });
  expect(db.mock.calls.map(([operation]) => operation)).toEqual(["maintenance", "jobs"]);
});
