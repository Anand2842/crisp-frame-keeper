const adminOrigin = "http://localhost:3000";
export const demoCandidateOrigin = "http://127.0.0.1:3000";
export const demoCandidateLink = demoCandidateOrigin + "/#candidate-demo";
export const demoEmails = { admin: "admin@aptitude.test", candidate: "employee@aptitude.test" } as const;
export const demoTestTitle = "Live monitoring practice";
export type DemoRole = keyof typeof demoEmails;

export function demoRole(host: string | null): DemoRole | null {
  if (process.env.ENABLE_LOCAL_DEMO !== "true" || process.env.APP_ORIGIN !== adminOrigin ||
    process.env.SUPABASE_URL !== "http://127.0.0.1:54321" ||
    process.env.RESEND_TEST_ENDPOINT !== "http://127.0.0.1:43994/emails") return null;
  if (host === "localhost:3000") return "admin";
  if (host === "127.0.0.1:3000") return "candidate";
  return null;
}
