import { z } from "zod";

const text = (limit: number) => z.string().trim().max(limit);
export const uuid = z.uuid();
export const email = z.email().max(254).transform((value) => value.toLowerCase());
const timestamp = z.iso.datetime({ offset: true });
const timezone = text(80).refine((zone) => {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
}, "Enter an IANA timezone, such as Asia/Kolkata");

export const release = z.object({
  at: timestamp, timezone, simultaneous: z.boolean(), notify: z.boolean(), review: z.boolean(),
});

export const configuration = z.object({
  title: text(150).min(1), description: text(4000), questionCount: z.number().int().min(1).max(200),
  durationSeconds: z.number().int().min(60).max(28800), passingMarks: z.number().min(0).max(200000),
  negativeMarking: z.boolean(), mode: z.enum(["one", "all"]),
  randomization: z.enum(["fixed", "questions", "questions_options"]),
  cameraMonitoring: z.boolean().default(false),
  requireCamera: z.boolean().default(false),
  startsAt: timestamp, endsAt: timestamp, resultAt: timestamp.nullable(),
  timezone, simultaneous: z.boolean(), notify: z.boolean(), review: z.boolean(),
}).superRefine((test, ctx) => {
  if (Date.parse(test.endsAt) - Date.parse(test.startsAt) < test.durationSeconds * 1000) ctx.addIssue({
    code: "custom", path: ["endsAt"], message: "Availability must cover at least the test duration.",
  });
  if (test.resultAt && test.simultaneous && Date.parse(test.resultAt) < Date.parse(test.endsAt)) ctx.addIssue({
    code: "custom", path: ["resultAt"], message: "A simultaneous release must be after the test closes.",
  });
}).transform((test) => test.requireCamera ? {
  ...test, cameraMonitoring: true, mode: "one" as const, randomization: "questions_options" as const,
} : test);

export const question = z.object({
  type: z.enum(["single", "multiple", "number"]), text: text(6000).min(1),
  image: z.union([z.url({ protocol: /^https$/ }), z.string().regex(/^\/api\/v1\/media\/[\da-f-]{36}$/i)]).nullable(),
  explanation: text(6000), marks: z.number().positive().max(1000), negative: z.number().min(0).max(1000),
  difficulty: z.enum(["easy", "medium", "hard"]), topic: text(100),
  options: z.array(z.object({ id: uuid, text: text(1000).min(1), correct: z.boolean() })).max(12),
  value: z.number().min(-1e15).max(1e15).nullable(), tolerance: z.number().min(0).max(1e15), partial: z.boolean(),
}).superRefine((q, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (q.type === "number") {
    if (q.value === null) issue("value", "Enter the correct number.");
    if (q.options.length) issue("options", "Numerical questions cannot have choices.");
    if (q.partial) issue("partial", "Partial marking is only available for multiple-select questions.");
  } else {
    if (q.options.length < 2) issue("options", "Add at least two choices.");
    if (new Set(q.options.map((o) => o.id)).size !== q.options.length ||
      new Set(q.options.map((o) => o.text.toLowerCase())).size !== q.options.length) issue("options", "Choices must be distinct.");
    const correct = q.options.filter((o) => o.correct).length;
    if (!correct || q.type === "single" && correct !== 1) issue("options", "Select the correct choice or choices.");
    if (q.type !== "multiple" && q.partial) issue("partial", "Partial marking is only available for multiple-select questions.");
  }
});

export const invite = z.object({
  name: text(150).min(1), email, employeeId: text(100).optional(),
  department: text(100).optional(), designation: text(100).optional(),
});
export const answer = z.object({
  value: z.union([z.array(uuid).max(12), z.number().min(-1e15).max(1e15), z.null()]),
  version: z.number().int().min(1).max(2147483647),
});
export const activity = z.discriminatedUnion("type", [
  z.object({ type: z.literal("question.viewed"), questionId: uuid }),
  z.object({ type: z.literal("attempt.heartbeat") }),
  z.object({ type: z.literal("browser.visibility"), hidden: z.boolean() }),
  z.object({ type: z.literal("integrity.hidden") }),
  z.object({ type: z.literal("integrity.fullscreen_exit") }),
  z.object({ type: z.literal("integrity.copy"), questionId: uuid }),
]);
export type TestConfiguration = z.infer<typeof configuration>;
export type Question = z.infer<typeof question>;
export type SafeQuestion = Pick<Question, "type" | "text" | "marks" | "image" | "topic" | "difficulty"> & {
  id: string; options: Array<{ id: string; text: string }>;
};
export type Answer = z.infer<typeof answer>;
