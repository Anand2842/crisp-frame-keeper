# Aptitude

A standalone employee assessment application. This directory is the Next.js application root. It uses a separate Supabase project so it can be tested without changing the Lovable-managed schema or deployment. Implementation and verification status are in [PROGRESS.md](../PROGRESS.md).

## Local setup

1. Use Node.js 22 or newer and run `npm ci` in this directory.
2. Start a local Supabase CLI project in a separate working directory, or create a dedicated hosted Supabase project. Use `supabase status` for local service URLs and keys. In the local CLI config, set `enable_signup = false` in both `[auth]` and `[auth.email]`.
3. In the new database, apply `db/schema.sql`, `db/exams.sql`, `db/admin.sql`, `db/storage.sql`, and `db/delivery.sql` in order with `psql -v ON_ERROR_STOP=1`. Use the database owner connection. These scripts initialize a fresh database.
4. Copy `.env.example` to `.env.local` and fill in the values. Generate `CRON_SECRET` with `openssl rand -hex 32` and `EMAIL_JOB_KEY` with `openssl rand -base64 32`. Keep the service-role key and both secrets server-side.
5. In the dedicated Supabase project, provision the first administrator using the Auth user-management controls. Confirm the administrator’s email, then insert the verified auth identity into `assessment.profiles` with the `admin` role. Ordinary sign-in never grants administrator rights.
6. Run `npm run dev` and open the configured `APP_ORIGIN`.

To bootstrap the administrator from the database after confirming the Auth user:

```sql
insert into assessment.profiles (id, email, full_name, role)
select id, lower(email), 'Assessment administrator', 'admin'
from auth.users
where lower(email) = 'admin@example.com' and email_confirmed_at is not null;
```

For a hosted deployment, point Vercel at this directory and set `APP_ORIGIN` to the exact HTTPS URL. Configure Supabase Cron to invoke the database maintenance function and the authenticated `POST /api/v1/jobs/process` endpoint. Use a verified Resend sender and configure Supabase Auth token lifetime, backup retention, and service monitoring in the dedicated project. The application queues email delivery and uses Resend idempotency keys for retries.

## Verification

- `npm run typecheck` checks application types.
- `npm run build` builds the production application.
- `psql "$DATABASE_URL" -f test/foundation.sql` exercises the installed schema against a disposable test database and rolls back its fixtures.

## Run the app on this Mac

The isolated development stack uses the `assessment` Colima profile and the ignored `.local-supabase/` Supabase CLI workspace. Create the loopback-only Docker bridge once, then use it whenever you start the assessment containers from this directory.

```sh
colima start --profile assessment
DOCKER_CONTEXT=colima-assessment docker network inspect assessment-loopback >/dev/null 2>&1 || \
  DOCKER_CONTEXT=colima-assessment docker network create \
    -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 assessment-loopback
DOCKER_CONTEXT=colima-assessment supabase start --workdir .local-supabase --network-id assessment-loopback \
  --exclude studio,imgproxy,edge-runtime,logflare,vector,supavisor,postgres-meta
npm run dev -- --hostname 127.0.0.1
```

In a second Terminal window, run the local email sink. This Mac’s Supabase Cron job dispatches delivery about every 30 seconds.

```sh
node test/email-sink.mjs
```

Open the local demo in Chrome. Select **Open admin demo**, then **Open candidate demo** to open the practice assessment in a second tab. The demo uses separate browser sessions so both roles can run side by side. The buttons require this Mac’s synthetic accounts, the local Supabase stack and test inbox, and `ENABLE_LOCAL_DEMO=true` in `.env.local`. [Open the local demo](http://localhost:3000)

To test the regular email flow on this Mac, use `admin@aptitude.test` or `employee@aptitude.test` and open the [admin inbox](http://127.0.0.1:43994/preview?to=admin%40aptitude.test) or the [candidate inbox](http://127.0.0.1:43994/preview?to=employee%40aptitude.test). Real employee delivery requires Resend.

### Live cameras

Enable **Allow live camera viewing** in a draft before publishing. During the exam, the candidate clicks **Share camera** and grants camera permission. In the admin tab, select the assessment under **Live monitoring** and click **Live cameras**. The gallery shows active participants and plays the camera tiles in view. Video sharing ends when the candidate stops sharing, leaves the exam, or submits.

Live video uses a LiveKit server. On this Mac, the local service listens on `ws://127.0.0.1:7880` and its private configuration is in the ignored `.local-supabase/livekit/` directory. To restart it, run `.local-supabase/livekit/livekit-server --config .local-supabase/livekit/config.yaml` from this directory. For a hosted deployment, set `LIVEKIT_URL` to the secure WebSocket endpoint and add its `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` as server environment variables. Verify candidate and administrator media connectivity from their actual networks before enabling camera viewing in employee tests. [LiveKit deployment documentation](https://docs.livekit.io/transport/self-hosting/deployment/)

### Run the acceptance checks

```sh
npm test
npm run typecheck
npm audit --audit-level=high
PLAYWRIGHT_CHANNEL=chrome npm run test:e2e
PLAYWRIGHT_BROWSER=firefox npm run test:e2e
PLAYWRIGHT_BROWSER=webkit npm run test:e2e
npm run test:load -- 200
```

The browser suite starts the app and email sink if they are absent. In a fresh local workspace without a Cron delivery endpoint, use `node test/email-sink.mjs --worker` to dispatch emails from the Mac. Pause automatic email dispatch when running the browser suite so the suite controls its test messages. The benchmark requires a running application and the isolated Supabase CLI stack. It seeds local accounts, opens 200 authenticated API sessions and one Realtime subscriber, records P95 operation times, validates every score, and removes its fixtures.

### Hosted launch configuration

1. Provision a dedicated Supabase project and Vercel application with `assessment/` as the root. On a Git-linked Vercel project, set the production branch to `assessment-platform`. Choose a Vercel region close to the Supabase database. Keep public email sign-ups disabled in Supabase Auth. Configure the token expiry and rate limits for the invitation workload.
2. Apply `db/schema.sql`, `db/exams.sql`, `db/admin.sql`, `db/storage.sql`, and `db/delivery.sql`. Create the initial administrator with the verified email bootstrap above.
3. Add server environment variables from `.env.example` in Vercel. Use an HTTPS origin and a trusted proxy header only if the proxy overwrites it. Add the verified Resend sender and Resend webhook signing secret. In Resend, point email delivery events at `/api/v1/webhooks/resend`.
4. Store the HTTPS application origin and the cron bearer secret in Supabase Vault as `assessment_origin` and `assessment_cron_secret`. Apply `db/cron.sql`. Run `psql "$DATABASE_URL" -f db/health.sql` after the worker's first scheduled response. This check exits nonzero for a stopped maintenance job, a missing worker HTTP success, or an overdue attempt. It reports recent worker failures and exhausted email retries for alerting.
5. Configure PostgreSQL retention and a separate backup for the private `assessment-images` bucket. Restore a database archive into a disposable target and compare test, attempt, and answer counts. Restore the image objects to a private test bucket and verify their checksums. Reapply the production Vault settings and Cron schedule during recovery.
6. Verify an invitation and a scheduled result email with an approved recipient. Confirm delivery receipts, role boundaries, live answer updates, and exports against the hosted URL before inviting employees.
