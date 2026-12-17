# Employee Aptitude Assessment Platform

## Outcome
Build a secure, invitation-only examination platform for administrators and employees. Administrators create and publish tests, invite candidates in bulk, monitor active attempts live, and release results on schedule. Candidates take only their assigned test, with answers saved automatically and timing controlled by the server.

## Implementation plan

### 1. Foundation and access control
- Scaffold the new web app using the stack supported by this project and enable Lovable Cloud.
- Establish administrator and candidate access with server-checked roles, protected profile and invitation records, and row-level access rules.
- Provide a controlled way to designate the first administrator; do not expose public administrator or candidate registration.
- Create only the data structures needed for tests, questions, candidates, invitations, attempts, answers, activity, scoring, publication, and audit history.

### 2. Test and question management
- Build administrator screens for draft tests, settings, question creation, preview, duplication, ordering, and publication.
- Support single-choice, multiple-select, and numerical questions, including the scoring rules in the PRD.
- Support validated CSV/XLSX question imports with row-level error feedback and a reusable question bank.
- Snapshot published test settings and question order for each attempt; prevent edits from silently changing existing attempts.

### 3. Bulk candidate invitations
- Add candidates and assigned tests through an administrator-only CSV bulk workflow.
- Validate and preview the import before saving; prevent duplicate candidate/test invitations.
- Send single-use, time-limited join links only as part of admin-initiated bulk invitations. Do not add a public candidate sign-up or request-link screen.
- Track invitation status and audit invitation and revocation actions.

### 4. Candidate examination experience
- Build the candidate dashboard, instructions and acknowledgment, and both all-at-once and one-question-at-a-time modes.
- Start attempts on the server, fix randomized ordering for the attempt, and derive countdowns from a server-recorded expiry time.
- Save answers automatically with confirmation states, retry/recovery behavior, and protection against older writes replacing newer answers.
- Resume the same attempt after refresh or disconnection; make submission idempotent and freeze answers after submission or expiry.
- Enforce one active session per attempt and one attempt per candidate/test.

### 5. Live administrator monitoring
- Show all invited candidates with status, progress, current question, activity, connection state, and time remaining.
- Add an individual read-only view of persisted answers and activity history.
- Deliver authorized live updates without page refresh; on reconnect, reload the authoritative snapshot before resuming updates.
- Keep correct answers and other candidates’ private information out of candidate views and live events.

### 6. Scoring, release, and reports
- Evaluate objective questions on the server, including exact-match, configured numerical tolerance, positive marks, and optional negative marks.
- Keep scores and correct answers hidden from candidates until the configured release time.
- Publish results through a retry-safe scheduled process; provide candidate result pages and administrator performance summaries.
- Export authorized reports as CSV and XLSX, and send result notices only after publication.

### 7. Verification and launch hardening
- Test scoring, invitation authorization, roles, row-level access, timer persistence, answer ordering, attempt state transitions, and result confidentiality.
- Exercise complete administrator and candidate journeys, including refresh, network recovery, duplicate submission, missed live events, and scheduled release.
- Review security and accessible keyboard use, then benchmark the PRD’s target of 200 simultaneous candidates and its stated response-time goals.

## Technical details
- The PRD names Next.js, but this empty Lovable project scaffolds web apps with TanStack Start. Use its server-side functions for privileged operations while preserving the PRD’s user-facing behavior.
- Use Lovable Cloud for managed data, authentication, file storage, and real-time updates; apply row-level access rules and server-side authorization to every protected operation.
- The PRD explicitly selects Resend for app email. No Resend connection is currently available to this project; link Resend and verify a sender domain before invitation and notification delivery can be exercised.
- Candidate join links are issued only through admin bulk invitations. There is no public link-request endpoint, so the plan does not add custom app-level throttling for one. Validate and authorize bulk invitation actions, and make sending retry-safe.
- Keep the professional, minimal enterprise visual direction from the PRD, with a distraction-free candidate experience and information-dense administrator views.

## Setup dependencies
- Designate the initial administrator during implementation.
- Connect Resend and verify the sender domain before testing delivery to employees.

## Not included in this release
AI question generation, webcam or AI proctoring, public self-registration, payments, multi-tenant billing, native mobile apps, adaptive tests, interview scheduling, and HRMS integrations.
