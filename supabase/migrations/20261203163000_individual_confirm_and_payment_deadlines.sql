-- Voeg individuele en expeditie-brede uiterste_betaaldatum toe (voor het 2e klokje op de betaalpagina)
-- en zorg dat lookup_deelnemer_bevestiging beide klokjes uit de database teruggeeft.

ALTER TABLE public.inschrijvingen
  ADD COLUMN IF NOT EXISTS uiterste_betaaldatum timestamptz;

ALTER TABLE public.reis_begeleiders
  ADD COLUMN IF NOT EXISTS uiterste_betaaldatum timestamptz NOT NULL DEFAULT '2026-12-05 20:00:00+01'::timestamptz;

UPDATE public.reis_begeleiders
SET uiterste_betaaldatum = COALESCE(uiterste_betaaldatum, '2026-12-05 20:00:00+01'::timestamptz);

CREATE OR REPLACE FUNCTION public.lookup_deelnemer_bevestiging(
  p_voornaam text,
  p_achternaam text,
  p_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name text;
  v_reversed_name text;
  v_clean_email text;
  v_record public.inschrijvingen%ROWTYPE;
  v_email_matches boolean;
  v_exp_deadline timestamptz;
  v_exp_payment_deadline timestamptz;
  v_reis_prijs numeric(10,2);
  v_effective_deadline timestamptz;
  v_effective_payment_deadline timestamptz;
  v_effective_status text;
  v_totaal numeric(10,2);
  v_betaald numeric(10,2);
BEGIN
  v_full_name := public.normalize_plottwist_name(coalesce(p_voornaam, '') || ' ' || coalesce(p_achternaam, ''));
  v_reversed_name := public.normalize_plottwist_name(coalesce(p_achternaam, '') || ' ' || coalesce(p_voornaam, ''));
  v_clean_email := lower(trim(coalesce(p_email, '')));

  IF v_full_name = '' OR trim(coalesce(p_voornaam, '')) = '' OR trim(coalesce(p_achternaam, '')) = '' THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT i.*
  INTO v_record
  FROM public.inschrijvingen i
  WHERE (
      public.normalize_plottwist_name(i.naam) = v_full_name
      OR public.normalize_plottwist_name(i.naam) = v_reversed_name
    )
    AND i.toegewezen_reis IS NOT NULL
    AND trim(i.toegewezen_reis) <> ''
  ORDER BY (CASE WHEN trim(coalesce(i.email, '')) <> '' THEN 0 ELSE 1 END), i.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  IF p_email IS NOT NULL THEN
    IF v_clean_email = '' THEN
      RETURN jsonb_build_object('found', false, 'reason', 'email_mismatch');
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.inschrijvingen e
      WHERE public.normalize_plottwist_name(e.naam) = public.normalize_plottwist_name(v_record.naam)
        AND lower(trim(coalesce(e.email, ''))) = v_clean_email
    )
    INTO v_email_matches;

    IF NOT v_email_matches THEN
      RETURN jsonb_build_object('found', false, 'reason', 'email_mismatch');
    END IF;
  END IF;

  SELECT rb.uiterste_bevestigingsdatum, rb.uiterste_betaaldatum, rb.reis_prijs
  INTO v_exp_deadline, v_exp_payment_deadline, v_reis_prijs
  FROM public.reis_begeleiders rb
  WHERE rb.week = v_record.toegewezen_reis
  LIMIT 1;

  IF v_exp_deadline IS NULL OR v_exp_payment_deadline IS NULL THEN
    SELECT
      COALESCE(v_exp_deadline, rb.uiterste_bevestigingsdatum),
      COALESCE(v_exp_payment_deadline, rb.uiterste_betaaldatum),
      COALESCE(v_reis_prijs, rb.reis_prijs)
    INTO v_exp_deadline, v_exp_payment_deadline, v_reis_prijs
    FROM public.reis_begeleiders rb
    WHERE rb.week = trim(regexp_replace(v_record.toegewezen_reis, '\s*\(Reis\s+\d+\)$', '', 'i'))
    LIMIT 1;
  END IF;

  v_effective_deadline := COALESCE(
    v_record.uiterste_bevestigingsdatum,
    v_exp_deadline,
    '2026-12-03 21:00:00+01'::timestamptz
  );

  v_effective_payment_deadline := COALESCE(
    v_record.uiterste_betaaldatum,
    v_exp_payment_deadline,
    '2026-12-05 20:00:00+01'::timestamptz
  );

  v_totaal := COALESCE(v_record.totaal_bedrag, v_reis_prijs, 450.00);
  v_betaald := COALESCE(v_record.betaald_bedrag, 0.00);
  v_effective_status := COALESCE(v_record.betaling_status, 'Wacht op bevestiging');

  -- Als een admin de bevestigingsdeadline heeft verlengd, ontgrendel dan automatisch 'Betaaltermijn verstreken'
  IF now() <= v_effective_deadline
     AND v_effective_status = 'Betaaltermijn verstreken'
     AND NOT COALESCE(v_record.reis_bevestigd, false)
     AND NOT COALESCE(v_record.geannuleerd, false)
     AND v_betaald <= 0 THEN
    v_effective_status := 'Wacht op bevestiging';
    UPDATE public.inschrijvingen
    SET betaling_status = 'Wacht op bevestiging'
    WHERE id = v_record.id
      AND betaling_status = 'Betaaltermijn verstreken';
  END IF;

  IF now() > v_effective_deadline
     AND NOT COALESCE(v_record.reis_bevestigd, false)
     AND NOT COALESCE(v_record.geannuleerd, false)
     AND v_betaald <= 0
     AND v_effective_status NOT IN (
       'Bevestigd (nog niet betaald)',
       'Betaling in verwerking',
       'Voorschot betaald',
       'Volledig betaald',
       'Geannuleerd'
     ) THEN
    v_effective_status := 'Betaaltermijn verstreken';
    UPDATE public.inschrijvingen
    SET betaling_status = 'Betaaltermijn verstreken'
    WHERE id = v_record.id
      AND COALESCE(betaling_status, 'Wacht op bevestiging') NOT IN (
        'Bevestigd (nog niet betaald)',
        'Betaling in verwerking',
        'Voorschot betaald',
        'Volledig betaald',
        'Geannuleerd'
      );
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
    'test_betaald_bedrag', COALESCE(v_record.test_betaald_bedrag, 0.00),
    'test_openstaand_bedrag', GREATEST(v_totaal - COALESCE(v_record.test_betaald_bedrag, 0.00), 0),
    'test_betaling_status', COALESCE(v_record.test_betaling_status, CASE WHEN COALESCE(v_record.reis_bevestigd, false) THEN 'Bevestigd (nog niet betaald)' ELSE v_effective_status END),
    'test_betaaldatum', v_record.test_betaaldatum,
    'test_mollie_transactienummer', v_record.test_mollie_transactienummer,
    'uiterste_bevestigingsdatum', v_effective_deadline,
    'uiterste_betaaldatum', v_effective_payment_deadline,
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
