-- Migration: Add explicit columns for agreement with terms & conditions on inschrijvingen
ALTER TABLE inschrijvingen
  ADD COLUMN IF NOT EXISTS akkoord_voorwaarden boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS akkoord_privacy boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS akkoord_aanvraag boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS akkoord_prijs text;

-- Backfill all existing registrations (checkboxes were mandatory on submission)
UPDATE inschrijvingen
SET
  akkoord_voorwaarden = COALESCE(akkoord_voorwaarden, true),
  akkoord_privacy = COALESCE(akkoord_privacy, true),
  akkoord_aanvraag = COALESCE(akkoord_aanvraag, true),
  akkoord_prijs = COALESCE(
    akkoord_prijs,
    CASE
      WHEN created_at >= '2026-11-25 14:02:05+00' THEN '€475 (Italië: €620)'
      ELSE '€450 Early Bird (Italië: €595)'
    END
  );
