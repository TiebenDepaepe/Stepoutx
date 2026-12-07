-- Zorg dat betalingen in `public.betalingen` altijd meeverhuizen wanneer een deelnemer
-- naar een andere reisgroep wordt verplaatst (bv. van "29 maart - 3 april" naar "29 maart - 3 april (Reis 3)"),
-- en dat `reconcile_inschrijving_betaling` betaalde transacties nooit meer kwijtraakt door een reiswissel.

-- 1. Synchroniseer eerst bestaande betalingen waarvan de deelnemer intussen naar een andere reis is verplaatst
UPDATE public.betalingen b
SET
  toegewezen_reis = i.toegewezen_reis,
  updated_at = now()
FROM public.inschrijvingen i
WHERE b.inschrijving_id = i.id
  AND i.toegewezen_reis IS NOT NULL
  AND trim(i.toegewezen_reis) <> ''
  AND b.toegewezen_reis IS DISTINCT FROM i.toegewezen_reis;

-- 2. Trigger zodat betalingen voortaan automatisch meeverhuizen bij een verplaatsing tussen reizen
CREATE OR REPLACE FUNCTION public.sync_betalingen_toegewezen_reis_on_move()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_trip text := trim(coalesce(OLD.toegewezen_reis, ''));
  v_new_trip text := trim(coalesce(NEW.toegewezen_reis, ''));
  v_norm_name text := public.normalize_plottwist_name(NEW.naam);
BEGIN
  IF v_new_trip <> '' AND v_new_trip IS DISTINCT FROM v_old_trip THEN
    UPDATE public.betalingen
    SET
      toegewezen_reis = v_new_trip,
      updated_at = now()
    WHERE inschrijving_id = NEW.id
       OR (
         v_old_trip <> ''
         AND toegewezen_reis = v_old_trip
         AND public.normalize_plottwist_name(deelnemer_naam) = v_norm_name
       );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_betalingen_toegewezen_reis_on_move ON public.inschrijvingen;

CREATE TRIGGER trg_sync_betalingen_toegewezen_reis_on_move
AFTER UPDATE OF toegewezen_reis ON public.inschrijvingen
FOR EACH ROW
EXECUTE FUNCTION public.sync_betalingen_toegewezen_reis_on_move();

-- 3. Verbeter reconcile_inschrijving_betaling zodat directe koppeling op inschrijving_id
--    altijd meetelt, ongeacht of toegewezen_reis ooit veranderd is.
CREATE OR REPLACE FUNCTION public.reconcile_inschrijving_betaling(p_inschrijving_id uuid, p_mode text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_record public.inschrijvingen%ROWTYPE;
  v_reis_prijs numeric(10,2);
  v_totaal numeric(10,2);
  v_net_paid numeric(10,2) := 0.00;
  v_total_refunded numeric(10,2) := 0.00;
  v_has_pending boolean := false;
  v_latest_paid_id text;
  v_latest_paid_at timestamptz;
  v_latest_tx_id text;
  v_latest_tx_status text;
  v_computed_status text;
  v_norm_name text;
BEGIN
  IF p_mode NOT IN ('test', 'live') THEN
    RAISE EXCEPTION 'Ongeldige Mollie-modus: %', p_mode;
  END IF;

  -- Rij vergrendelen tegen race conditions bij gelijktijdige webhooks
  SELECT *
  INTO v_record
  FROM public.inschrijvingen
  WHERE id = p_inschrijving_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inschrijving niet gevonden: %', p_inschrijving_id;
  END IF;

  v_norm_name := public.normalize_plottwist_name(v_record.naam);

  -- Haal reisprijs op uit reis_begeleiders indien ingesteld
  SELECT rb.reis_prijs
  INTO v_reis_prijs
  FROM public.reis_begeleiders rb
  WHERE rb.week = v_record.toegewezen_reis
  LIMIT 1;

  IF v_reis_prijs IS NULL AND v_record.toegewezen_reis IS NOT NULL THEN
    SELECT rb.reis_prijs
    INTO v_reis_prijs
    FROM public.reis_begeleiders rb
    WHERE rb.week = trim(regexp_replace(v_record.toegewezen_reis, '\s*\(Reis\s+\d+\)$', '', 'i'))
    LIMIT 1;
  END IF;

  v_totaal := COALESCE(v_record.totaal_bedrag, v_reis_prijs, 450.00);

  -- Sommeer alle geverifieerde betaalde bedragen (minus terugbetalingen) voor deze deelnemer + modus.
  -- Matcht altijd op inschrijving_id (ook na verplaatsing tussen reizen) OF op genormaliseerde naam binnen dezelfde reis.
  SELECT
    COALESCE(SUM(
      CASE
        WHEN b.status IN ('paid', 'partially_refunded', 'refunded')
        THEN GREATEST(b.bedrag - COALESCE(b.refunded_amount, 0.00), 0.00)
        ELSE 0.00
      END
    ), 0.00),
    COALESCE(SUM(COALESCE(b.refunded_amount, 0.00)), 0.00),
    BOOL_OR(b.status IN ('pending', 'authorized'))
  INTO v_net_paid, v_total_refunded, v_has_pending
  FROM public.betalingen b
  WHERE b.mollie_mode = p_mode
    AND (
      b.inschrijving_id = v_record.id
      OR (
        b.toegewezen_reis = v_record.toegewezen_reis
        AND public.normalize_plottwist_name(b.deelnemer_naam) = v_norm_name
      )
    );

  -- Laatste succesvolle betaling (voor betaaldatum & transactienummer)
  SELECT b.mollie_payment_id, COALESCE(b.paid_at, b.updated_at)
  INTO v_latest_paid_id, v_latest_paid_at
  FROM public.betalingen b
  WHERE b.mollie_mode = p_mode
    AND (
      b.inschrijving_id = v_record.id
      OR (
        b.toegewezen_reis = v_record.toegewezen_reis
        AND public.normalize_plottwist_name(b.deelnemer_naam) = v_norm_name
      )
    )
    AND b.status IN ('paid', 'partially_refunded')
  ORDER BY COALESCE(b.paid_at, b.updated_at) DESC
  LIMIT 1;

  -- Allerlaatste transactie (voor status bij mislukt/geannuleerd/verlopen/terugbetaald)
  SELECT b.mollie_payment_id, b.status
  INTO v_latest_tx_id, v_latest_tx_status
  FROM public.betalingen b
  WHERE b.mollie_mode = p_mode
    AND (
      b.inschrijving_id = v_record.id
      OR (
        b.toegewezen_reis = v_record.toegewezen_reis
        AND public.normalize_plottwist_name(b.deelnemer_naam) = v_norm_name
      )
    )
  ORDER BY b.updated_at DESC, b.created_at DESC
  LIMIT 1;

  -- Bepaal de juiste betalingsstatus
  IF v_net_paid >= v_totaal THEN
    v_computed_status := 'Volledig betaald';
  ELSIF v_net_paid > 0 AND v_total_refunded > 0 THEN
    v_computed_status := 'Gedeeltelijk terugbetaald';
  ELSIF v_net_paid > 0 THEN
    v_computed_status := 'Voorschot betaald';
  ELSIF v_total_refunded > 0 AND v_net_paid = 0 THEN
    v_computed_status := 'Terugbetaald';
  ELSIF COALESCE(v_has_pending, false) THEN
    v_computed_status := 'Betaling in verwerking';
  ELSIF v_latest_tx_status = 'failed' THEN
    v_computed_status := 'Betaling mislukt';
  ELSIF v_latest_tx_status = 'canceled' THEN
    v_computed_status := 'Betaling geannuleerd';
  ELSIF v_latest_tx_status = 'expired' THEN
    v_computed_status := 'Betaling verlopen';
  ELSIF COALESCE(v_record.reis_bevestigd, false) THEN
    v_computed_status := 'Bevestigd (nog niet betaald)';
  ELSIF COALESCE(v_record.geannuleerd, false) THEN
    v_computed_status := 'Geannuleerd';
  ELSE
    v_computed_status := 'Wacht op bevestiging';
  END IF;

  -- Strikte scheiding tussen live en test op inschrijvingen
  IF p_mode = 'live' THEN
    UPDATE public.inschrijvingen
    SET
      totaal_bedrag = v_totaal,
      betaald_bedrag = v_net_paid,
      betaling_status = v_computed_status,
      betaaldatum = COALESCE(v_latest_paid_at, betaaldatum),
      mollie_transactienummer = COALESCE(v_latest_paid_id, v_latest_tx_id, mollie_transactienummer)
    WHERE id = v_record.id
       OR (
         public.normalize_plottwist_name(naam) = v_norm_name
         AND toegewezen_reis = v_record.toegewezen_reis
       );
  ELSE
    UPDATE public.inschrijvingen
    SET
      totaal_bedrag = v_totaal,
      test_betaald_bedrag = v_net_paid,
      test_betaling_status = v_computed_status,
      test_betaaldatum = COALESCE(v_latest_paid_at, test_betaaldatum),
      test_mollie_transactienummer = COALESCE(v_latest_paid_id, v_latest_tx_id, test_mollie_transactienummer)
    WHERE id = v_record.id
       OR (
         public.normalize_plottwist_name(naam) = v_norm_name
         AND toegewezen_reis = v_record.toegewezen_reis
       );
  END IF;

  RETURN jsonb_build_object(
    'inschrijving_id', v_record.id,
    'mode', p_mode,
    'totaal_bedrag', v_totaal,
    'betaald_bedrag', v_net_paid,
    'openstaand_bedrag', GREATEST(v_totaal - v_net_paid, 0.00),
    'betaling_status', v_computed_status,
    'betaaldatum', v_latest_paid_at,
    'mollie_transactienummer', COALESCE(v_latest_paid_id, v_latest_tx_id)
  );
END;
$function$;
