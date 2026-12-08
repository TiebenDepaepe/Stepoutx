-- Verwijder de automatische deadline-blokkade ('Betaaltermijn verstreken') zodat
-- elke ingedeelde, niet-geannuleerde deelnemer altijd kan bevestigen en betalen zonder klokje.

-- 1. Ontgrendel alle actieve ingedeelde deelnemers die nog op 'Betaaltermijn verstreken' stonden
UPDATE public.inschrijvingen
SET betaling_status = CASE
  WHEN COALESCE(reis_bevestigd, false) THEN 'Bevestigd (nog niet betaald)'
  ELSE 'Wacht op bevestiging'
END
WHERE toegewezen_reis IS NOT NULL
  AND trim(toegewezen_reis) <> ''
  AND COALESCE(geannuleerd, false) = false
  AND COALESCE(betaald_bedrag, 0) <= 0
  AND betaling_status = 'Betaaltermijn verstreken';

-- 2. Update lookup_deelnemer_bevestiging zodat niemand nog geblokkeerd wordt op een verstreken klokje
CREATE OR REPLACE FUNCTION public.lookup_deelnemer_bevestiging(
  p_voornaam text,
  p_achternaam text,
  p_email text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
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

  IF v_exp_deadline IS NULL OR v_exp_payment_deadline IS NULL OR v_reis_prijs IS NULL THEN
    SELECT
      COALESCE(v_exp_deadline, rb.uiterste_bevestigingsdatum),
      COALESCE(v_exp_payment_deadline, rb.uiterste_betaaldatum),
      COALESCE(v_reis_prijs, rb.reis_prijs)
    INTO v_exp_deadline, v_exp_payment_deadline, v_reis_prijs
    FROM public.reis_begeleiders rb
    WHERE rb.week = trim(regexp_replace(v_record.toegewezen_reis, '\s*\(Reis\s+\d+\)$', '', 'i'))
    LIMIT 1;
  END IF;

  v_effective_deadline := COALESCE(v_record.uiterste_bevestigingsdatum, v_exp_deadline);
  v_effective_payment_deadline := COALESCE(v_record.uiterste_betaaldatum, v_exp_payment_deadline);

  v_totaal := COALESCE(v_record.totaal_bedrag, v_reis_prijs, 450.00);
  v_betaald := COALESCE(v_record.betaald_bedrag, 0.00);
  v_effective_status := COALESCE(v_record.betaling_status, 'Wacht op bevestiging');

  -- Ontgrendel automatisch als een rij nog op 'Betaaltermijn verstreken' staat (geen tijdslimiet meer)
  IF v_effective_status = 'Betaaltermijn verstreken'
     AND NOT COALESCE(v_record.geannuleerd, false)
     AND v_betaald <= 0 THEN
    v_effective_status := CASE
      WHEN COALESCE(v_record.reis_bevestigd, false) THEN 'Bevestigd (nog niet betaald)'
      ELSE 'Wacht op bevestiging'
    END;
    UPDATE public.inschrijvingen
    SET betaling_status = v_effective_status
    WHERE id = v_record.id
      AND betaling_status = 'Betaaltermijn verstreken';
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
