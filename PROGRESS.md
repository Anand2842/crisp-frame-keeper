# Employee Aptitude Assessment Platform

This checklist tracks the finalized PRD. The verified assessment app is available on [main](https://github.com/Anand2842/crisp-frame-keeper/tree/main). Phase checkpoints were recorded on [assessment-platform](https://github.com/Anand2842/crisp-frame-keeper/tree/assessment-platform). A phase is complete after its implementation and acceptance checks pass.

| Phase | Status | GitHub |
| --- | --- | --- |
| 1. Foundation | Verified locally | `assessment-platform` |
| 2. Test and question management | Verified locally | `assessment-platform` |
| 3. Invitations and email | Verified locally · hosted sender pending | `assessment-platform` |
| 4. Examination engine | Verified locally | `assessment-platform` |
| 5. Live monitoring | Verified locally | `assessment-platform` |
| 6. Scoring, results, and export | Verified locally · hosted notifications pending | `assessment-platform` |
| 7. Hardening and launch | Local and managed Supabase staging verified · production launch pending | `assessment-platform` |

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
- [x] Verify the local email inbox, failure recovery, and delivery through Supabase Cron. Push the phase.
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
- [x] Verify scheduled publication on managed Supabase and queued notifications through the test inbox.
- [ ] Verify result notifications through the production Resend sender.

## Phase 7 · Hardening and launch

- [x] Run the browser, keyboard, authorization, and 200-candidate load checks.
- [x] Build for production, audit dependencies, verify a local backup restore, run operational health checks, and push the local release.
- [x] Provision a dedicated managed Supabase staging project and confirm public Auth sign-up is disabled.
- [x] Verify the exam workflow with synthetic candidates on managed Supabase staging.
- [ ] Provision the dedicated hosted Supabase and Vercel production environment, enable backups and alerts, and connect a verified Resend sender.
- [ ] Verify the hosted workflow using a designated recipient and record production launch.

## Demo access and live cameras

- [x] Add direct local demo buttons for administrators and candidates with independent sessions in two browser tabs.
- [x] Add per-assessment live camera viewing, candidate-controlled sharing, and a gallery in Live monitoring.
- [x] Verify two simultaneous video-only feeds, stopping one feed, and ending the other on submission.
- [x] Complete a five-candidate rehearsal against managed Supabase staging.
- [ ] Verify hosted media connectivity, physical cameras across supported browsers, and camera throughput with a full cohort.

The full Chrome suite passed, including the local camera workflow with two simulated feeds. Firefox passed the ten regular workflows and passed a separate camera rerun with loopback ICE enabled and host-address obfuscation disabled in its isolated test profile. WebKit passed the ten regular workflows. The managed staging app rejected the local demo login route.

## Camera-first exam pilot

- [x] Add required camera preflight, server verification during the exam, and a lock that keeps the server deadline running.
- [x] Add question watermarks, browser integrity events, and audited administrator accommodation and review.
- [x] Apply the standalone database update to local and managed Supabase staging.
- [x] Verify camera denial, interruption, recovery, device restrictions, submission and expiry while locked, and both accommodation paths.
- [x] Rehearse a proctored 40-question exam with five simultaneous cameras, scheduled release, and both export formats.
- [ ] Confirm the retention policy, hosted email delivery, and camera connectivity from the actual pilot devices before inviting employees.

All 13 workflows passed in Chrome and Firefox. WebKit passed the 10 non-camera workflows. Required-camera checks covered permission denial, server lease expiry, reconnect and refresh, same-attempt device restrictions, submission of saved answers while locked, and automatic expiry. Both administrator accommodation paths preserved the deadline. The authorization tests rejected browser claims of camera verification, and the 30-day telemetry cleanup was verified on local and managed Supabase.

The managed staging rehearsal used five synthetic invitations and 40 questions. All five camera-only streams played together. A camera interruption locked one exam, appeared in its timeline, and let the candidate recover the same saved answer and deadline. All five candidates submitted and received one test-inbox notification after the scheduled release. Both CSV and XLSX downloads passed. The app, LiveKit, and email sink ran on this Mac. The staging database, Auth, Realtime, and publication Cron were managed by Supabase.

## Verification log

- Foundation passed on the isolated local Supabase project. SQL checks confirmed RLS and private data boundaries. Chrome verified admin sign-in, magic-link single use, unauthenticated access rejection, and cross-origin mutation rejection.

- Seven browser workflows passed in each of Chrome, Firefox, and WebKit, including mobile-width keyboard sign-in. Seven unit tests and the PostgreSQL authorization and scoring assertions passed.
- The production build and type check passed. The dependency audit reported zero known vulnerabilities at verification time.
- The dedicated local Auth project rejected public sign-up and accepted administrator-led magic-link creation. Local Cron retried a failed send and delivered the demonstration invitation.
- The launch recovery drill restored 44 tests, 21 attempts, 27 saved answers, and 55 Auth user records into a disposable database. All seven private image objects were separately restored and matched their original SHA-256 hashes.

### Local 200-candidate benchmark

The latest passing run used the production Next.js build and the isolated Supabase stack on this Mac with four virtual CPUs and 3 GiB of VM memory. One administrator subscribed during the answer burst.

| Operation | Local result | PRD target |
| --- | ---: | ---: |
| Live overview API snapshot | 58 ms P95 across 20 snapshots | 2,500 ms P95 |
| Question navigation activity | 358 ms P95 | 500 ms P95 |
| Answer persistence | 497 ms P95 | 1,000 ms P95 |
| Admin live update | 549 ms P95 | 2,000 ms P95 |
| Submission acknowledgement | 585 ms P95 | 2,000 ms P95 |
| Scoring all 200 submissions | 600 ms total | 10,000 ms |

All 200 saved-answer events reached the subscriber and all 200 attempts were scored. Earlier reruns reached 524–920 ms P95 for the question navigation API. A profiled rerun measured 498 ms P95, followed by the passing 358 ms run above. The overview measurement covers the local API response. Hosted latency and production email delivery are pending.

### Launch hardening follow-up

- Nine browser workflows passed in each of Chrome, Firefox, and WebKit. Eleven unit tests, PostgreSQL authorization and scoring tests, the production build, and the dependency audit passed.
- A repeated start request remained responsive while the attempt row was locked. A staggered result release left the examination open to later candidates within its availability window.
- The administrator recovered the persisted answer snapshot after reconnecting, then received disconnected and reconnected candidate events. Live monitoring and results each reached candidate 510 beyond the initial API page.
- The email worker claims jobs individually within its execution deadline. Cron health now verifies actual worker HTTP responses. The health check reported an inactive worker in a rollback-only test.
- Upload, JSON, and webhook bodies are bounded while being read. Multipart uploads also work without a declared content length.
- Unstarted invitations expire with a live dashboard update. Delivery retries skip revoked and expired invitations. The rollback-only authorization, lifecycle, and scoring checks passed in both databases.
- The Mac's Supabase ports now bind to loopback. After a database restart reused a `pg_net` request ID, the dispatch log accepted the new request, the scheduled worker delivered a fresh local magic link, and the health check passed.

### Managed Supabase staging

- A dedicated Supabase project in Mumbai is healthy. Public sign-up attempts were denied. The database authorization and scoring checks passed, and row-level security was verified on all 13 private application tables.
- Chrome connected the production build running on this Mac to managed Supabase Auth, PostgreSQL, Storage, and Realtime. Synthetic users completed magic-link sign-in, individual and CSV invitations, both exam modes, answer persistence and refresh, submission, and CSV/XLSX exports. The private image API and test ownership checks passed.
- Hosted Supabase Cron finalized a timed-out attempt and published a second attempt's results after the configured release time. The local email sink received one result notification from the queue when the worker was run twice.
- A completed candidate reauthenticated after archive and opened their published result.
- The first browser run missed a live update while connecting. The dashboard now waits for the database change feed to confirm readiness and refreshes the persisted snapshot on confirmation. The delayed-confirmation regression passed in Chrome, Firefox, and WebKit. The managed staging smoke test passed with the fix.

### Five-candidate rehearsal

- Published a 40-question synthetic assessment and imported five invitations in one CSV. All five magic links arrived in the test inbox, and all five candidates started and submitted.
- Chrome played five simultaneous simulated camera feeds. All five saved answers appeared in live monitoring, an individual answer was visible, and the camera feeds closed on submission.
- All five results stayed hidden until the scheduled release. The five scores matched the test answers, each candidate received one result notification through the test inbox, and both CSV and XLSX reports downloaded.
- Supabase Auth, PostgreSQL, Realtime, and publication Cron ran on managed staging. The Next.js app, LiveKit media service, and test inbox ran on the Mac.
- The first rehearsal attempt found the local database unavailable after the Mac ran low on space. After restarting the existing assessment VM, local admin sign-in, the email worker health check, and an existing demo submission were verified.

### Hosted launch gate

- The only signed-in Vercel team is on Hobby. An approved commercial-use team is pending.
- Production Supabase provisioning, managed backup and alert configuration, the verified Resend sender, and the designated administrator/test recipient are pending.
- The first live pilot on participants’ own devices also needs a reachable HTTPS application and LiveKit endpoint, with delivery and camera connectivity verified from the pilot devices.
