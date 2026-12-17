# Employee Aptitude Assessment Platform

This checklist tracks the finalized PRD. A phase is complete after its implementation and acceptance checks pass. GitHub pushes are tracked separately.

| Phase | Status | GitHub |
| --- | --- | --- |
| 1. Foundation | Verified locally | `assessment-platform` |
| 2. Test and question management | Verified locally | `assessment-platform` |
| 3. Invitations and email | Verified locally · hosted sender pending | `assessment-platform` |
| 4. Examination engine | Verified locally | `assessment-platform` |
| 5. Live monitoring | Verified locally | `assessment-platform` |
| 6. Scoring, results, and export | Verified locally · hosted notifications pending | `assessment-platform` |
| 7. Hardening and launch | Pending | Pending |

## Phase 1 · Foundation

- [x] Scaffold the standalone Next.js and TypeScript app under `assessment/`.
- [x] Draft the standalone Supabase schema, grants, RLS, and protected API routes.
- [x] Complete the sign-in screen and validate admin and candidate authentication boundaries.
- [x] Install dependencies and pass type checking, the production build, Supabase schema checks, and the browser magic-link test.
- [x] Push the foundation to the `assessment-platform` GitHub branch.

## Phase 2 · Test and question management

- [x] Implement the test lifecycle, question bank, ordering, and validated CSV/XLSX import.
- [x] Create, import, reorder, publish, and duplicate a 40-question test in Chrome. Verify private image upload.
- [x] Push the phase to GitHub.

## Phase 3 · Invitations and email

- [x] Implement individual and bulk invitations, passwordless link verification, and the email queue.
- [x] Verify bulk CSV validation, duplicate handling, single-use links, revoked-link denial, and signed delivery events.
- [x] Verify the local email inbox and push the phase.
- [ ] Verify delivery and retry with a real Resend sender.

## Phase 4 · Examination engine

- [x] Implement database operations for authoritative timing, stable question order, versioned answers, and idempotent submission.
- [x] Build candidate instructions, both presentations, countdown, offline recovery, and submission.
- [x] Verify refresh, offline recovery, authorization, stale-write protection, second-session blocking, and expiry. Push the phase.

## Phase 5 · Live monitoring

- [x] Implement the live table, persisted answers, activity, and snapshot recovery using Supabase Realtime.
- [x] Verify browser updates and delivery of all 200 live events in the local benchmark. Push the phase.

## Phase 6 · Scoring, results, and export

- [x] Implement objective scoring, result publication, and CSV/XLSX export.
- [x] Verify pre-release confidentiality, scoring rules, CSV and Excel exports, and idempotent result notification.
- [x] Verify local Cron maintenance and the queued notification pipeline. Push the phase.
- [ ] Verify scheduled publication and notifications in a hosted environment.

## Phase 7 · Hardening and launch

- [ ] Run browser, accessibility, authorization, and 200-candidate load tests.
- [ ] Configure deployment, backups, monitoring, and operational alerts.
- [ ] Verify the deployed workflow and push the release.

## Verification log

- Foundation passed on the isolated local Supabase project. SQL checks confirmed RLS and private data boundaries. Chrome verified admin sign-in, magic-link single use, unauthenticated access rejection, and cross-origin mutation rejection.
- The standalone app uses a distinct GitHub branch so the connected Lovable branch does not receive the stack change automatically.
