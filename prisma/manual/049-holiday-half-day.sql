-- 049-holiday-half-day.sql
--
-- Adds a half-day flag to holidays. A half-day holiday (e.g. 24 Dec, 31 Dec) is
-- a day the office is open only half the day: leave booked on it is charged 0.5
-- instead of a full day, and a full day off cannot be taken. A normal (full)
-- holiday keeps removing the whole day from the leave charge.
--
-- Safe to re-run (IF NOT EXISTS). The default false leaves every existing
-- holiday behaving exactly as before.

ALTER TABLE "holidays"
  ADD COLUMN IF NOT EXISTS "halfDay" BOOLEAN NOT NULL DEFAULT false;
