-- Migration: 2-staps bevestigingsflow (bevestigen/annuleren binnen 24u vanaf 1 dec 18:00, daarna betalen voor 5 dec)

-- 1. Extra kolommen op inschrijvingen voor reisbevestiging & annulatie
ALTER TABLE inschrijvingen
  ADD COLUMN IF NOT EXISTS reis_bevestigd boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS reis_bevestigd_datum timestamptz,
  ADD COLUMN IF NOT EXISTS prijs_bevestigd boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS geannuleerd boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS geannuleerd_datum timestamptz;

-- 2. Zet de standaard bevestigingsdeadline op 2 december 2026 om 18:00 uur CET (24 uur vanaf 1 dec 18:00)
ALTER TABLE reis_begeleiders
  ALTER COLUMN uiterste_bevestigingsdatum SET DEFAULT '2026-12-02 18:00:00+01'::timestamptz;

UPDATE reis_begeleiders
SET uiterste_bevestigingsdatum = '2026-12-02 18:00:00+01'::timestamptz
WHERE uiterste_bevestigingsdatum IS NULL
   OR uiterste_bevestigingsdatum = '2026-12-05 23:59:59+01'::timestamptz;

-- 3. Update lookup_deelnemer_bevestiging met nieuwe velden en 24u deadline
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
    '2026-12-02 18:00:00+01'::timestamptz
  );

  v_totaal := COALESCE(v_record.totaal_bedrag, 450.00);
  v_betaald := COALESCE(v_record.betaald_bedrag, 0.00);
  v_effective_status := COALESCE(v_record.betaling_status, 'Wacht op bevestiging');

  -- Alleen verstrijken als ze nog NIET bevestigd, geannuleerd of betaald hebben binnen de 24u-deadline
  IF now() > v_effective_deadline
     AND NOT COALESCE(v_record.reis_bevestigd, false)
     AND NOT COALESCE(v_record.geannuleerd, false)
     AND v_betaald <= 0
     AND v_effective_status NOT IN ('Bevestigd (nog niet betaald)', 'Voorschot betaald', 'Volledig betaald', 'Geannuleerd') THEN
    v_effective_status := 'Betaaltermijn verstreken';
    UPDATE inschrijvingen
    SET betaling_status = 'Betaaltermijn verstreken'
    WHERE id = v_record.id
      AND COALESCE(betaling_status, 'Wacht op bevestiging') NOT IN ('Bevestigd (nog niet betaald)', 'Voorschot betaald', 'Volledig betaald', 'Geannuleerd');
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
    'gekozen_betaaloptie', v_record.gekozen_betaaloptie,
    'reis_bevestigd', COALESCE(v_record.reis_bevestigd, false),
    'reis_bevestigd_datum', v_record.reis_bevestigd_datum,
    'prijs_bevestigd', COALESCE(v_record.prijs_bevestigd, false),
    'geannuleerd', COALESCE(v_record.geannuleerd, false),
    'geannuleerd_datum', v_record.geannuleerd_datum
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.lookup_deelnemer_bevestiging(text, text) TO anon, authenticated;

-- 4. Nieuwe RPC: Bevestig reis (zonder betaling) of Annuleer reis & inschrijving
CREATE OR REPLACE FUNCTION public.submit_reis_beslissing(
  p_inschrijving_id uuid,
  p_voornaam text,
  p_achternaam text,
  p_actie text, -- 'bevestig' of 'annuleer'
  p_prijs_akkoord boolean DEFAULT false,
  p_voorwaarden_akkoord boolean DEFAULT false,
  p_versie text DEFAULT 'v2026.11 – Algemene Voorwaarden StepOut! Expedition BV'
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

  IF p_actie = 'annuleer' THEN
    UPDATE inschrijvingen
    SET
      reis_bevestigd = false,
      geannuleerd = true,
      geannuleerd_datum = v_now,
      betaling_status = 'Geannuleerd'
    WHERE public.normalize_plottwist_name(naam) = public.normalize_plottwist_name(v_record.naam);

    RETURN public.lookup_deelnemer_bevestiging(p_voornaam, p_achternaam);
  END IF;

  IF p_actie = 'bevestig' THEN
    IF NOT p_prijs_akkoord THEN
      RAISE EXCEPTION 'Bevestig eerst de betaling van €450.';
    END IF;
    IF NOT p_voorwaarden_akkoord THEN
      RAISE EXCEPTION 'Ga eerst akkoord met de algemene voorwaarden.';
    END IF;

    UPDATE inschrijvingen
    SET
      reis_bevestigd = true,
      reis_bevestigd_datum = COALESCE(reis_bevestigd_datum, v_now),
      prijs_bevestigd = true,
      geannuleerd = false,
      geannuleerd_datum = NULL,
      bevestiging_voorwaarden_akkoord = true,
      bevestiging_voorwaarden_datum = v_now,
      bevestiging_voorwaarden_versie = p_versie,
      bevestiging_voorwaarden_naam = trim(coalesce(p_voornaam, '') || ' ' || coalesce(p_achternaam, '')),
      akkoord_voorwaarden = true,
      betaling_status = CASE
        WHEN betaling_status IN ('Voorschot betaald', 'Volledig betaald') THEN betaling_status
        ELSE 'Bevestigd (nog niet betaald)'
      END
    WHERE public.normalize_plottwist_name(naam) = public.normalize_plottwist_name(v_record.naam);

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

    RETURN public.lookup_deelnemer_bevestiging(p_voornaam, p_achternaam);
  END IF;

  RAISE EXCEPTION 'Ongeldige actie.';
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_reis_beslissing(uuid, text, text, text, boolean, boolean, text) TO anon, authenticated;
