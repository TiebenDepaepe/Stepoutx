-- Migration: PlotTwist Bevestigings- en betalingssysteem

-- 1. Uitbreiden van inschrijvingen met bevestigings- en betalingsvelden
ALTER TABLE inschrijvingen
  ADD COLUMN IF NOT EXISTS betaling_status text DEFAULT 'Wacht op bevestiging',
  ADD COLUMN IF NOT EXISTS totaal_bedrag numeric(10,2) DEFAULT 450.00,
  ADD COLUMN IF NOT EXISTS betaald_bedrag numeric(10,2) DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS betaaldatum timestamptz,
  ADD COLUMN IF NOT EXISTS mollie_transactienummer text,
  ADD COLUMN IF NOT EXISTS uiterste_bevestigingsdatum timestamptz,
  ADD COLUMN IF NOT EXISTS uiterste_resterende_betaaldatum text,
  ADD COLUMN IF NOT EXISTS bevestiging_voorwaarden_akkoord boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS bevestiging_voorwaarden_datum timestamptz,
  ADD COLUMN IF NOT EXISTS bevestiging_voorwaarden_versie text,
  ADD COLUMN IF NOT EXISTS bevestiging_voorwaarden_naam text,
  ADD COLUMN IF NOT EXISTS gekozen_betaaloptie text;

-- 2. Uitbreiden van reis_begeleiders met deadline per expeditie (standaard 5 december 2026 om 23:59 CET)
ALTER TABLE reis_begeleiders
  ADD COLUMN IF NOT EXISTS uiterste_bevestigingsdatum timestamptz DEFAULT '2026-12-05 23:59:59+01'::timestamptz;

UPDATE reis_begeleiders
SET uiterste_bevestigingsdatum = COALESCE(uiterste_bevestigingsdatum, '2026-12-05 23:59:59+01'::timestamptz);

-- Zorg dat bestaande ingedeelde deelnemers standaard waarden hebben
UPDATE inschrijvingen
SET
  betaling_status = COALESCE(betaling_status, 'Wacht op bevestiging'),
  totaal_bedrag = COALESCE(totaal_bedrag, 450.00),
  betaald_bedrag = COALESCE(betaald_bedrag, 0.00),
  bevestiging_voorwaarden_akkoord = COALESCE(bevestiging_voorwaarden_akkoord, false);

-- 3. Audit-tabel voor aanvaarding van algemene voorwaarden bij reisbevestiging
CREATE TABLE IF NOT EXISTS bevestiging_voorwaarden_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inschrijving_id uuid REFERENCES inschrijvingen(id) ON DELETE SET NULL,
  deelnemer_naam text NOT NULL,
  toegewezen_reis text,
  voorwaarden_versie text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE bevestiging_voorwaarden_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated read bevestiging_voorwaarden_logs" ON bevestiging_voorwaarden_logs;
CREATE POLICY "Authenticated read bevestiging_voorwaarden_logs"
  ON bevestiging_voorwaarden_logs
  FOR SELECT
  TO authenticated
  USING (true);

-- 4. Hulpfunctie om namen te normaliseren (hoofdletterongevoelig, negeert extra spaties)
CREATE OR REPLACE FUNCTION public.normalize_plottwist_name(raw_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(regexp_replace(trim(coalesce(raw_name, '')), '\s+', ' ', 'g'));
$$;

-- 5. Veilige RPC-functie voor deelnemer-identificatie op de bevestigingspagina
CREATE OR REPLACE FUNCTION public.lookup_deelnemer_bevestiging(
  p_voornaam text,
  p_achternaam text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name text;
  v_reversed_name text;
  v_record inschrijvingen%ROWTYPE;
  v_exp_deadline timestamptz;
  v_effective_deadline timestamptz;
  v_effective_status text;
  v_totaal numeric(10,2);
  v_betaald numeric(10,2);
BEGIN
  v_full_name := public.normalize_plottwist_name(coalesce(p_voornaam, '') || ' ' || coalesce(p_achternaam, ''));
  v_reversed_name := public.normalize_plottwist_name(coalesce(p_achternaam, '') || ' ' || coalesce(p_voornaam, ''));

  IF v_full_name = '' OR trim(coalesce(p_voornaam, '')) = '' OR trim(coalesce(p_achternaam, '')) = '' THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  -- Zoek eerst een rij van deze persoon die effectief is ingedeeld in een expeditie
  SELECT i.*
  INTO v_record
  FROM inschrijvingen i
  WHERE (
      public.normalize_plottwist_name(i.naam) = v_full_name
      OR public.normalize_plottwist_name(i.naam) = v_reversed_name
    )
    AND i.toegewezen_reis IS NOT NULL
    AND trim(i.toegewezen_reis) <> ''
  ORDER BY i.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  -- Haal eventuele expeditie-deadline op uit reis_begeleiders (eerst exacte tripKey, anders basis-week)
  SELECT rb.uiterste_bevestigingsdatum
  INTO v_exp_deadline
  FROM reis_begeleiders rb
  WHERE rb.week = v_record.toegewezen_reis
  LIMIT 1;

  IF v_exp_deadline IS NULL THEN
    SELECT rb.uiterste_bevestigingsdatum
    INTO v_exp_deadline
    FROM reis_begeleiders rb
    WHERE rb.week = trim(regexp_replace(v_record.toegewezen_reis, '\s*\(Reis\s+\d+\)$', '', 'i'))
    LIMIT 1;
  END IF;

  v_effective_deadline := COALESCE(
    v_record.uiterste_bevestigingsdatum,
    v_exp_deadline,
    '2026-12-05 23:59:59+01'::timestamptz
  );

  v_totaal := COALESCE(v_record.totaal_bedrag, 450.00);
  v_betaald := COALESCE(v_record.betaald_bedrag, 0.00);
  v_effective_status := COALESCE(v_record.betaling_status, 'Wacht op bevestiging');

  -- Als de deadline verstreken is en er nog niet betaald is, zet status op 'Betaaltermijn verstreken'
  IF now() > v_effective_deadline
     AND v_betaald <= 0
     AND v_effective_status NOT IN ('Voorschot betaald', 'Volledig betaald') THEN
    v_effective_status := 'Betaaltermijn verstreken';
    UPDATE inschrijvingen
    SET betaling_status = 'Betaaltermijn verstreken'
    WHERE id = v_record.id
      AND COALESCE(betaling_status, 'Wacht op bevestiging') NOT IN ('Voorschot betaald', 'Volledig betaald');
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_record.id,
    'naam', trim(v_record.naam),
    'toegewezen_reis', v_record.toegewezen_reis,
    'expeditie_datum', trim(regexp_replace(v_record.toegewezen_reis, '\s*\(Reis\s+\d+\)$', '', 'i')),
    'totaal_bedrag', v_totaal,
    'betaald_bedrag', v_betaald,
    'openstaand_bedrag', GREATEST(v_totaal - v_betaald, 0),
    'betaling_status', v_effective_status,
    'betaaldatum', v_record.betaaldatum,
    'mollie_transactienummer', v_record.mollie_transactienummer,
    'uiterste_bevestigingsdatum', v_effective_deadline,
    'uiterste_resterende_betaaldatum', v_record.uiterste_resterende_betaaldatum,
    'bevestiging_voorwaarden_akkoord', COALESCE(v_record.bevestiging_voorwaarden_akkoord, false),
    'bevestiging_voorwaarden_datum', v_record.bevestiging_voorwaarden_datum,
    'bevestiging_voorwaarden_versie', v_record.bevestiging_voorwaarden_versie,
    'gekozen_betaaloptie', v_record.gekozen_betaaloptie
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.lookup_deelnemer_bevestiging(text, text) TO anon, authenticated;

-- 6. Veilige RPC-functie om het akkoord met de algemene voorwaarden onmiddellijk op te slaan
CREATE OR REPLACE FUNCTION public.accept_bevestiging_voorwaarden(
  p_inschrijving_id uuid,
  p_voornaam text,
  p_achternaam text,
  p_versie text DEFAULT 'v2026.11 (StepOut! Expedition BV)'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name text;
  v_reversed_name text;
  v_record inschrijvingen%ROWTYPE;
  v_now timestamptz := now();
  v_new_status text;
BEGIN
  v_full_name := public.normalize_plottwist_name(coalesce(p_voornaam, '') || ' ' || coalesce(p_achternaam, ''));
  v_reversed_name := public.normalize_plottwist_name(coalesce(p_achternaam, '') || ' ' || coalesce(p_voornaam, ''));

  SELECT i.*
  INTO v_record
  FROM inschrijvingen i
  WHERE i.id = p_inschrijving_id
    AND (
      public.normalize_plottwist_name(i.naam) = v_full_name
      OR public.normalize_plottwist_name(i.naam) = v_reversed_name
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deelnemer niet gevonden of naam komt niet overeen.';
  END IF;

  v_new_status := CASE
    WHEN v_record.betaling_status IN ('Voorschot betaald', 'Volledig betaald') THEN v_record.betaling_status
    ELSE 'Algemene voorwaarden aanvaard'
  END;

  -- Update alle rijen van deze deelnemer zodat er geen verschil is bij dubbele formulieren
  UPDATE inschrijvingen
  SET
    bevestiging_voorwaarden_akkoord = true,
    bevestiging_voorwaarden_datum = v_now,
    bevestiging_voorwaarden_versie = p_versie,
    bevestiging_voorwaarden_naam = trim(coalesce(p_voornaam, '') || ' ' || coalesce(p_achternaam, '')),
    akkoord_voorwaarden = true,
    betaling_status = v_new_status
  WHERE public.normalize_plottwist_name(naam) = public.normalize_plottwist_name(v_record.naam);

  -- Sla onwijzigbare logregel op
  INSERT INTO bevestiging_voorwaarden_logs (
    inschrijving_id,
    deelnemer_naam,
    toegewezen_reis,
    voorwaarden_versie,
    accepted_at
  ) VALUES (
    v_record.id,
    trim(v_record.naam),
    v_record.toegewezen_reis,
    p_versie,
    v_now
  );

  RETURN jsonb_build_object(
    'success', true,
    'accepted_at', v_now,
    'versie', p_versie,
    'betaling_status', v_new_status
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.accept_bevestiging_voorwaarden(uuid, text, text, text) TO anon, authenticated;

-- 7. Veilige RPC-functie om betaalkeuze of afgeronde betaling te registreren
CREATE OR REPLACE FUNCTION public.register_deelnemer_betaling(
  p_inschrijving_id uuid,
  p_voornaam text,
  p_achternaam text,
  p_optie text, -- 'voorschot' (€250) of 'volledig' (€450)
  p_voltooid boolean DEFAULT false,
  p_transactienummer text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name text;
  v_reversed_name text;
  v_record inschrijvingen%ROWTYPE;
  v_now timestamptz := now();
  v_totaal numeric(10,2);
  v_betaald numeric(10,2);
  v_status text;
BEGIN
  v_full_name := public.normalize_plottwist_name(coalesce(p_voornaam, '') || ' ' || coalesce(p_achternaam, ''));
  v_reversed_name := public.normalize_plottwist_name(coalesce(p_achternaam, '') || ' ' || coalesce(p_voornaam, ''));

  SELECT i.*
  INTO v_record
  FROM inschrijvingen i
  WHERE i.id = p_inschrijving_id
    AND (
      public.normalize_plottwist_name(i.naam) = v_full_name
      OR public.normalize_plottwist_name(i.naam) = v_reversed_name
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deelnemer niet gevonden.';
  END IF;

  IF NOT COALESCE(v_record.bevestiging_voorwaarden_akkoord, false) THEN
    RAISE EXCEPTION 'Je moet eerst akkoord gaan met de algemene voorwaarden vooraleer je kan betalen.';
  END IF;

  v_totaal := COALESCE(v_record.totaal_bedrag, 450.00);

  IF p_voltooid THEN
    IF p_optie = 'volledig' THEN
      v_betaald := v_totaal;
      v_status := 'Volledig betaald';
    ELSE
      v_betaald := GREATEST(COALESCE(v_record.betaald_bedrag, 0.00), 250.00);
      v_status := CASE WHEN v_betaald >= v_totaal THEN 'Volledig betaald' ELSE 'Voorschot betaald' END;
    END IF;

    UPDATE inschrijvingen
    SET
      gekozen_betaaloptie = p_optie,
      betaald_bedrag = v_betaald,
      betaling_status = v_status,
      betaaldatum = COALESCE(betaaldatum, v_now),
      mollie_transactienummer = COALESCE(NULLIF(trim(p_transactienummer), ''), mollie_transactienummer)
    WHERE public.normalize_plottwist_name(naam) = public.normalize_plottwist_name(v_record.naam);
  ELSE
    UPDATE inschrijvingen
    SET gekozen_betaaloptie = p_optie
    WHERE public.normalize_plottwist_name(naam) = public.normalize_plottwist_name(v_record.naam);
  END IF;

  RETURN public.lookup_deelnemer_bevestiging(p_voornaam, p_achternaam);
END;
$$;

GRANT EXECUTE ON FUNCTION public.register_deelnemer_betaling(uuid, text, text, text, boolean, text) TO anon, authenticated;
