# Aptitude

A standalone employee assessment application. This directory is the Next.js application root. It uses a separate Supabase project so it can be tested without changing the Lovable-managed schema or deployment. Implementation and verification status are in [PROGRESS.md](../PROGRESS.md).

## Local setup

1. Use Node.js 22 or newer and run `npm ci` in this directory.
2. Start a local Supabase CLI project in a separate working directory, or create a dedicated hosted Supabase project. Use `supabase status` for local service URLs and keys.
3. In the new database, apply `db/schema.sql`, `db/exams.sql`, and `db/admin.sql` in order with `psql -v ON_ERROR_STOP=1`. Use the database owner connection. These scripts initialize a fresh database.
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
