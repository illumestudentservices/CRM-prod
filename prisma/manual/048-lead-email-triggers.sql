-- 048 — Lead workflow emails (automated, institution-scoped).
--
-- Requested by Marketing (Nesrin, on Annie's behalf) for Keyano College: when a
-- lead attached to a client reaches a pipeline stage, send that student one
-- templated email automatically. Two new tables + two new enum types.
--
--   * lead_email_triggers — the configured "when X reaches stage Y, send Z".
--   * lead_email_sends     — one row per (lead, trigger) attempt. Its UNIQUE
--                            constraint is the idempotency guard: a trigger is
--                            sent to a given lead at most once, even if the lead
--                            bounces in and out of the stage.
--
-- ★ RUN AS THE APP ROLE (illume_test on test, illume on prod), NOT postgres.
-- A type or table created by postgres is INVISIBLE to the app in
-- information_schema (see 026/040/042). The ownership blocks below hand every
-- object to whatever role owns `leads`, so prod and test stay consistent.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/manual/048-lead-email-triggers.sql
--
-- Deploy pattern: run on TEST (illume_crm_test) first, then PROD (illume_crm).
-- Additive only — no existing row is read or written.

BEGIN;

-- 1. Enum types. IF NOT EXISTS guards make the script safe to re-run.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'LeadEmailConsentType') THEN
    CREATE TYPE "LeadEmailConsentType" AS ENUM ('SERVICE', 'MARKETING');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'LeadEmailSendStatus') THEN
    CREATE TYPE "LeadEmailSendStatus" AS ENUM (
      'SENT', 'FAILED', 'SKIPPED_NO_EMAIL', 'SKIPPED_DO_NOT_CONTACT', 'SKIPPED_NO_CONSENT'
    );
  END IF;
END $$;

-- 2. The trigger table. FK to institutions; ON DELETE CASCADE because a trigger
--    has no meaning once its client is gone.
CREATE TABLE IF NOT EXISTS "lead_email_triggers" (
  "id"            TEXT PRIMARY KEY,
  "institutionId" TEXT NOT NULL REFERENCES "institutions"("id") ON DELETE CASCADE,
  "stage"         "LeadStage" NOT NULL,
  "name"          TEXT NOT NULL,
  "subject"       TEXT NOT NULL,
  "bodyHtml"      TEXT NOT NULL,
  "consentType"   "LeadEmailConsentType" NOT NULL DEFAULT 'SERVICE',
  "isActive"      BOOLEAN NOT NULL DEFAULT TRUE,
  "createdById"   TEXT NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "lead_email_triggers_institutionId_stage_isActive_idx"
  ON "lead_email_triggers" ("institutionId", "stage", "isActive");

-- At most ONE active trigger per (institution, stage). A partial unique index —
-- inactive drafts don't collide, so a client can keep an old copy switched off.
-- Prisma cannot express a partial unique, so it lives here and the API relies
-- on it.
CREATE UNIQUE INDEX IF NOT EXISTS "lead_email_triggers_one_active_per_stage"
  ON "lead_email_triggers" ("institutionId", "stage")
  WHERE "isActive" = TRUE;

-- 3. The send-log table. FKs to leads and the trigger, both CASCADE.
CREATE TABLE IF NOT EXISTS "lead_email_sends" (
  "id"        TEXT PRIMARY KEY,
  "leadId"    TEXT NOT NULL REFERENCES "leads"("id") ON DELETE CASCADE,
  "triggerId" TEXT NOT NULL REFERENCES "lead_email_triggers"("id") ON DELETE CASCADE,
  "stage"     "LeadStage" NOT NULL,
  "toEmail"   TEXT,
  "status"    "LeadEmailSendStatus" NOT NULL,
  "reason"    TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Idempotency guard: one attempt per (lead, trigger).
CREATE UNIQUE INDEX IF NOT EXISTS "lead_email_sends_leadId_triggerId_key"
  ON "lead_email_sends" ("leadId", "triggerId");

CREATE INDEX IF NOT EXISTS "lead_email_sends_triggerId_createdAt_idx"
  ON "lead_email_sends" ("triggerId", "createdAt");

-- 4. Ownership. Whoever runs this (often a superuser) created the objects, but
--    the app connects as the role that owns `leads`. Hand everything over so
--    the app has full access and prod/test behave the same.
DO $$
DECLARE app_role text;
BEGIN
  SELECT tableowner INTO app_role FROM pg_tables WHERE tablename = 'leads';
  IF app_role IS NULL THEN
    RAISE EXCEPTION 'leads table not found — wrong database?';
  END IF;
  EXECUTE format('ALTER TABLE "lead_email_triggers" OWNER TO %I', app_role);
  EXECUTE format('ALTER TABLE "lead_email_sends"    OWNER TO %I', app_role);
  EXECUTE format('ALTER TYPE  "LeadEmailConsentType" OWNER TO %I', app_role);
  EXECUTE format('ALTER TYPE  "LeadEmailSendStatus"  OWNER TO %I', app_role);
END $$;

-- 5. Post-conditions. Abort loudly if anything is missing or mis-owned.
DO $$
DECLARE want text; got text;
BEGIN
  SELECT tableowner INTO want FROM pg_tables WHERE tablename = 'leads';

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'lead_email_triggers') THEN
    RAISE EXCEPTION 'lead_email_triggers was not created';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'lead_email_sends') THEN
    RAISE EXCEPTION 'lead_email_sends was not created';
  END IF;

  SELECT pg_get_userbyid(typowner) INTO got FROM pg_type WHERE typname = 'LeadEmailConsentType';
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION 'type LeadEmailConsentType owned by % but leads by % — rerun as the app role', got, want;
  END IF;
END $$;

COMMIT;
