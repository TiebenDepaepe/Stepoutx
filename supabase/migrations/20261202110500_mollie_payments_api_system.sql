-- Migration: Volledige veilige Mollie Payments API integratie
-- Vervangt statische betaallinks en client-side betalingsbevestiging door:
-- 1. Aparte tabel `betalingen` gekoppeld aan deelnemer & expeditie, met strikte scheiding tussen test & live
-- 2. Idempotente webhook-audit tabel `mollie_webhook_logs`
-- 3. Atomaire server-side reconciliatiefunctie `reconcile_inschrijving_betaling` (alleen voor service_role)
-- 4. Verwijdering van onveilige publieke RPC `register_deelnemer_betaling`

-- 1. Verwijder de oude onveilige client-side betaal-RPC (betalingen mogen NOOIT vanuit de browser als betaald worden gemarkeerd)
DROP FUNCTION IF EXISTS public.register_deelnemer_betaling(uuid, text, text, text, boolean, text);

-- 2. Reisprijs op reis_begeleiders zodat prijzen centraal uit de database kunnen komen
ALTER TABLE public.reis_begeleiders
  ADD COLUMN IF NOT EXISTS reis_prijs numeric(10,2) NOT NULL DEFAULT 450.00;

UPDATE public.reis_begeleiders
SET reis_prijs = COALESCE(reis_prijs, 450.00);

-- 3. Aparte test-betalingskolommen op inschrijvingen zodat testbetalingen NOOIT echte live-cijfers vervuilen
ALTER TABLE public.inschrijvingen
  ADD COLUMN IF NOT EXISTS test_betaling_status text DEFAULT 'Wacht op bevestiging',
  ADD COLUMN IF NOT EXISTS test_betaald_bedrag numeric(10,2) DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS test_betaaldatum timestamptz,
  ADD COLUMN IF NOT EXISTS test_mollie_transactienummer text;

-- 4. Centrale tabel voor alle Mollie betalingen (1 rij per Mollie transactie)
CREATE TABLE IF NOT EXISTS public.betalingen (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  inschrijving_id uuid NOT NULL REFERENCES public.inschrijvingen(id) ON DELETE CASCADE,
  deelnemer_naam text NOT NULL,
  deelnemer_email text NOT NULL,
  toegewezen_reis text NOT NULL,
  mollie_payment_id text UNIQUE,
  mollie_mode text NOT NULL CHECK (mollie_mode IN ('test', 'live')),
  payment_type text NOT NULL CHECK (payment_type IN ('voorschot', 'volledig', 'restbetaling')),
  bedrag numeric(10,2) NOT NULL CHECK (bedrag > 0),
  valuta text NOT NULL DEFAULT 'EUR',
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN (
      'open',
      'pending',
      'authorized',
      'paid',
      'canceled',
      'expired',
      'failed',
      'refunded',
      'partially_refunded'
    )
  ),
  refunded_amount numeric(10,2) NOT NULL DEFAULT 0.00 CHECK (refunded_amount >= 0),
  method text,
  description text NOT NULL,
  checkout_url text,
  paid_at timestamptz,
  failed_at timestamptz,
  canceled_at timestamptz,
  expired_at timestamptz,
  refunded_at timestamptz,
  last_webhook_at timestamptz,
  webhook_event_count integer NOT NULL DEFAULT 0,
  mollie_details jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_betalingen_inschrijving_mode
  ON public.betalingen (inschrijving_id, mollie_mode);

CREATE INDEX IF NOT EXISTS idx_betalingen_reis_mode
  ON public.betalingen (toegewezen_reis, mollie_mode);

CREATE INDEX IF NOT EXISTS idx_betalingen_status
  ON public.betalingen (status);

CREATE INDEX IF NOT EXISTS idx_betalingen_created_at
  ON public.betalingen (created_at DESC);

ALTER TABLE public.betalingen ENABLE ROW LEVEL SECURITY;

-- Enkel ingelogde admins mogen betalingen rechtstreeks lezen; alle schrijfacties gebeuren via Edge Functions (service_role)
DROP POLICY IF EXISTS "Authenticated read betalingen" ON public.betalingen;
CREATE POLICY "Authenticated read betalingen"
  ON public.betalingen
  FOR SELECT
  TO authenticated
  USING (true);

-- 5. Idempotente webhook- en synchronisatielog om dubbele verwerking te voorkomen
CREATE TABLE IF NOT EXISTS public.mollie_webhook_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mollie_payment_id text NOT NULL,
  mollie_mode text NOT NULL CHECK (mollie_mode IN ('test', 'live')),
  previous_status text,
  new_status text NOT NULL,
  refunded_amount numeric(10,2) NOT NULL DEFAULT 0.00,
  dedup_key text NOT NULL UNIQUE,
  source text NOT NULL DEFAULT 'webhook',
  payload_summary jsonb,
  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mollie_webhook_logs_payment
  ON public.mollie_webhook_logs (mollie_payment_id, processed_at DESC);

ALTER TABLE public.mollie_webhook_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated read mollie_webhook_logs" ON public.mollie_webhook_logs;
CREATE POLICY "Authenticated read mollie_webhook_logs"
  ON public.mollie_webhook_logs
  FOR SELECT
  TO authenticated
  USING (true);

-- 6. Atomaire reconciliatiefunctie (enkel uitvoerbaar door service_role via Edge Functions)
-- Berekent het exacte betaalde bedrag steeds opnieuw uit de geverifieerde Mollie-transacties in `betalingen`.
-- Hierdoor is dubbele verwerking van webhooks wiskundig onmogelijk.
CREATE OR REPLACE FUNCTION public.reconcile_inschrijving_betaling(
  p_inschrijving_id uuid,
  p_mode text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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

  -- Sommeer alle geverifieerde betaalde bedragen (minus terugbetalingen) voor deze deelnemer + reis + modus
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
    AND b.toegewezen_reis = v_record.toegewezen_reis
    AND (
      b.inschrijving_id = v_record.id
      OR public.normalize_plottwist_name(b.deelnemer_naam) = v_norm_name
    );

  -- Laatste succesvolle betaling (voor betaaldatum & transactienummer)
  SELECT b.mollie_payment_id, COALESCE(b.paid_at, b.updated_at)
  INTO v_latest_paid_id, v_latest_paid_at
  FROM public.betalingen b
  WHERE b.mollie_mode = p_mode
    AND b.toegewezen_reis = v_record.toegewezen_reis
    AND (
      b.inschrijving_id = v_record.id
      OR public.normalize_plottwist_name(b.deelnemer_naam) = v_norm_name
    )
    AND b.status IN ('paid', 'partially_refunded')
  ORDER BY COALESCE(b.paid_at, b.updated_at) DESC
  LIMIT 1;

  -- Allerlaatste transactie (voor status bij mislukt/geannuleerd/verlopen/terugbetaald)
  SELECT b.mollie_payment_id, b.status
  INTO v_latest_tx_id, v_latest_tx_status
  FROM public.betalingen b
  WHERE b.mollie_mode = p_mode
    AND b.toegewezen_reis = v_record.toegewezen_reis
    AND (
      b.inschrijving_id = v_record.id
      OR public.normalize_plottwist_name(b.deelnemer_naam) = v_norm_name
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
    WHERE public.normalize_plottwist_name(naam) = v_norm_name
      AND toegewezen_reis = v_record.toegewezen_reis;
  ELSE
    UPDATE public.inschrijvingen
    SET
      totaal_bedrag = v_totaal,
      test_betaald_bedrag = v_net_paid,
      test_betaling_status = v_computed_status,
      test_betaaldatum = COALESCE(v_latest_paid_at, test_betaaldatum),
      test_mollie_transactienummer = COALESCE(v_latest_paid_id, v_latest_tx_id, test_mollie_transactienummer)
    WHERE public.normalize_plottwist_name(naam) = v_norm_name
      AND toegewezen_reis = v_record.toegewezen_reis;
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
$$;

REVOKE ALL ON FUNCTION public.reconcile_inschrijving_betaling(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_inschrijving_betaling(uuid, text) TO service_role;

-- 7. Update lookup_deelnemer_bevestiging zodat het ook reis_prijs uit reis_begeleiders meeneemt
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
  v_reis_prijs numeric(10,2);
  v_effective_deadline timestamptz;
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

  -- Controleer e-mailadres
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

  SELECT rb.uiterste_bevestigingsdatum, rb.reis_prijs
  INTO v_exp_deadline, v_reis_prijs
  FROM public.reis_begeleiders rb
  WHERE rb.week = v_record.toegewezen_reis
  LIMIT 1;

  IF v_exp_deadline IS NULL THEN
    SELECT rb.uiterste_bevestigingsdatum, COALESCE(v_reis_prijs, rb.reis_prijs)
    INTO v_exp_deadline, v_reis_prijs
    FROM public.reis_begeleiders rb
    WHERE rb.week = trim(regexp_replace(v_record.toegewezen_reis, '\s*\(Reis\s+\d+\)$', '', 'i'))
    LIMIT 1;
  END IF;

  v_effective_deadline := COALESCE(
    v_record.uiterste_bevestigingsdatum,
    v_exp_deadline,
    '2026-12-02 21:00:00+01'::timestamptz
  );

  v_totaal := COALESCE(v_record.totaal_bedrag, v_reis_prijs, 450.00);
  v_betaald := COALESCE(v_record.betaald_bedrag, 0.00);
  v_effective_status := COALESCE(v_record.betaling_status, 'Wacht op bevestiging');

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

GRANT EXECUTE ON FUNCTION public.lookup_deelnemer_bevestiging(text, text, text) TO anon, authenticated;

-- 8. Versterk submit_reis_beslissing met e-mailcontrole
CREATE OR REPLACE FUNCTION public.submit_reis_beslissing(
  p_inschrijving_id uuid,
  p_voornaam text,
  p_achternaam text,
  p_actie text,
  p_prijs_akkoord boolean DEFAULT false,
  p_voorwaarden_akkoord boolean DEFAULT false,
  p_versie text DEFAULT 'v2026.11 – Algemene Voorwaarden StepOut! Expedition BV',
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
  v_email_matches boolean;
  v_record public.inschrijvingen%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  v_full_name := public.normalize_plottwist_name(coalesce(p_voornaam, '') || ' ' || coalesce(p_achternaam, ''));
  v_reversed_name := public.normalize_plottwist_name(coalesce(p_achternaam, '') || ' ' || coalesce(p_voornaam, ''));
  v_clean_email := lower(trim(coalesce(p_email, '')));

  SELECT i.*
  INTO v_record
  FROM public.inschrijvingen i
  WHERE i.id = p_inschrijving_id
    AND (
      public.normalize_plottwist_name(i.naam) = v_full_name
      OR public.normalize_plottwist_name(i.naam) = v_reversed_name
    )
    AND i.toegewezen_reis IS NOT NULL
    AND trim(i.toegewezen_reis) <> ''
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deelnemer niet gevonden of naam komt niet overeen.';
  END IF;

  IF p_email IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.inschrijvingen e
      WHERE public.normalize_plottwist_name(e.naam) = public.normalize_plottwist_name(v_record.naam)
        AND lower(trim(coalesce(e.email, ''))) = v_clean_email
    )
    INTO v_email_matches;

    IF NOT v_email_matches THEN
      RAISE EXCEPTION 'E-mailadres komt niet overeen met de inschrijving.';
    END IF;
  END IF;

  IF p_actie = 'annuleer' THEN
    IF COALESCE(v_record.betaald_bedrag, 0) > 0 THEN
      RAISE EXCEPTION 'Je hebt al een betaling voldaan. Neem contact op met PlotTwist om wijzigingen te bespreken.';
    END IF;

    UPDATE public.inschrijvingen
    SET
      reis_bevestigd = false,
      geannuleerd = true,
      geannuleerd_datum = v_now,
      betaling_status = 'Geannuleerd',
      test_betaling_status = CASE
        WHEN COALESCE(test_betaald_bedrag, 0) > 0 THEN test_betaling_status
        ELSE 'Geannuleerd'
      END
    WHERE public.normalize_plottwist_name(naam) = public.normalize_plottwist_name(v_record.naam);

    RETURN public.lookup_deelnemer_bevestiging(p_voornaam, p_achternaam, p_email);
  END IF;

  IF p_actie = 'bevestig' THEN
    IF NOT p_prijs_akkoord THEN
      RAISE EXCEPTION 'Bevestig eerst het totaalbedrag van de reis.';
    END IF;
    IF NOT p_voorwaarden_akkoord THEN
      RAISE EXCEPTION 'Ga eerst akkoord met de algemene voorwaarden.';
    END IF;

    UPDATE public.inschrijvingen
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
        WHEN betaling_status IN ('Voorschot betaald', 'Volledig betaald', 'Betaling in verwerking') THEN betaling_status
        ELSE 'Bevestigd (nog niet betaald)'
      END,
      test_betaling_status = CASE
        WHEN test_betaling_status IN ('Voorschot betaald', 'Volledig betaald', 'Betaling in verwerking') THEN test_betaling_status
        ELSE 'Bevestigd (nog niet betaald)'
      END
    WHERE public.normalize_plottwist_name(naam) = public.normalize_plottwist_name(v_record.naam);

    INSERT INTO public.bevestiging_voorwaarden_logs (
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

    RETURN public.lookup_deelnemer_bevestiging(p_voornaam, p_achternaam, p_email);
  END IF;

  RAISE EXCEPTION 'Ongeldige actie.';
END;
$$;

DROP FUNCTION IF EXISTS public.submit_reis_beslissing(uuid, text, text, text, boolean, boolean, text);
GRANT EXECUTE ON FUNCTION public.submit_reis_beslissing(uuid, text, text, text, boolean, boolean, text, text) TO anon, authenticated;
