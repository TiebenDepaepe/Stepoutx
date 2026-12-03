import {
  calculateRemainingPaymentDeadline,
  getBaseExpeditionDate,
  getCorsHeaders,
  getMollieConfig,
  getSupabaseAdmin,
  jsonResponse,
  syncBetalingWithMollie,
  type BetalingRow,
} from '../_shared/mollie.ts';

/**
 * Veilige statuscontrole voor de bevestigings- & betaalpagina (/bevestig).
 * - Kan opgevraagd worden met `{ modeOnly: true }` om de actieve Mollie-modus ('test' | 'live') te tonen.
 * - Kan opgevraagd worden met `{ paymentRef: '<uuid>' }` wanneer iemand terugkeert van Mollie.
 *   Markeert NOOIT iets als betaald op basis van de terugkeer: controleert altijd de echte status
 *   via de Mollie API op de server!
 */
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  try {
    const { apiKey, mode } = getMollieConfig();

    if (req.method === 'GET') {
      const url = new URL(req.url);
      const paymentRef = (url.searchParams.get('payment_ref') || '').trim();
      if (!paymentRef) {
        return jsonResponse(req, { activeMode: mode });
      }
      return await handlePaymentRefLookup(req, apiKey, mode, paymentRef);
    }

    if (req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const paymentRef = String(body?.paymentRef || body?.payment_ref || '').trim();

      if (body?.modeOnly || !paymentRef) {
        return jsonResponse(req, { activeMode: mode });
      }

      return await handlePaymentRefLookup(req, apiKey, mode, paymentRef);
    }

    return jsonResponse(req, { error: 'Gebruik GET of POST.' }, 405);
  } catch (err) {
    console.error('mollie-payment-status fout:', err);
    const message =
      err instanceof Error ? err.message : 'Kon betaalstatus niet controleren.';
    return jsonResponse(req, { error: message }, 500);
  }
});

async function handlePaymentRefLookup(
  req: Request,
  apiKey: string,
  activeMode: 'test' | 'live',
  paymentRef: string
): Promise<Response> {
  if (!/^[0-9a-f-]{36}$/i.test(paymentRef)) {
    return jsonResponse(req, { error: 'Ongeldige betalingsreferentie.' }, 400);
  }

  const { supabase } = getSupabaseAdmin();

  const { data: betaling, error: fetchError } = await supabase
    .from('betalingen')
    .select('*')
    .eq('reference_token', paymentRef)
    .maybeSingle();

  if (fetchError || !betaling) {
    return jsonResponse(
      req,
      { error: 'Betaling niet gevonden.', activeMode },
      404
    );
  }

  let typedBetaling = betaling as BetalingRow;

  // Controleer altijd de werkelijke status rechtstreeks bij de Mollie API als de modus overeenkomt
  if (typedBetaling.mollie_payment_id && typedBetaling.mollie_mode === activeMode) {
    const syncResult = await syncBetalingWithMollie(
      supabase,
      apiKey,
      typedBetaling,
      'return_check'
    );
    typedBetaling = syncResult.payment;
  }

  // Haal bijgewerkte inschrijving op voor weergave aan de deelnemer (geen gevoelige extra velden lekken)
  const { data: inschrijving } = await supabase
    .from('inschrijvingen')
    .select(
      'id, naam, toegewezen_reis, totaal_bedrag, betaald_bedrag, betaling_status, betaaldatum, mollie_transactienummer, test_betaald_bedrag, test_betaling_status, test_betaaldatum, test_mollie_transactienummer, uiterste_bevestigingsdatum, uiterste_betaaldatum, uiterste_resterende_betaaldatum, bevestiging_voorwaarden_akkoord, bevestiging_voorwaarden_datum, bevestiging_voorwaarden_versie, gekozen_betaaloptie, reis_bevestigd, reis_bevestigd_datum, prijs_bevestigd, geannuleerd, geannuleerd_datum'
    )
    .eq('id', typedBetaling.inschrijving_id)
    .single();

  if (!inschrijving) {
    return jsonResponse(req, { error: 'Deelnemer niet gevonden.', activeMode }, 404);
  }

  const totaal = Number(inschrijving.totaal_bedrag ?? 450);
  const isTestTx = typedBetaling.mollie_mode === 'test';
  const effectivePaid = Number(
    (isTestTx ? inschrijving.test_betaald_bedrag : inschrijving.betaald_bedrag) ?? 0
  );
  const effectiveStatus = isTestTx
    ? inschrijving.test_betaling_status || 'Bevestigd (nog niet betaald)'
    : inschrijving.betaling_status || 'Bevestigd (nog niet betaald)';
  const effectivePaidDate = isTestTx ? inschrijving.test_betaaldatum : inschrijving.betaaldatum;
  const effectiveMollieId = isTestTx
    ? inschrijving.test_mollie_transactienummer
    : inschrijving.mollie_transactienummer;

  const baseWeek = getBaseExpeditionDate(String(inschrijving.toegewezen_reis || ''));
  const { data: tripDeadlineRows } = await supabase
    .from('reis_begeleiders')
    .select('week, uiterste_bevestigingsdatum, uiterste_betaaldatum')
    .in('week', [String(inschrijving.toegewezen_reis || ''), baseWeek]);

  const exactTrip = (tripDeadlineRows || []).find((r) => r.week === inschrijving.toegewezen_reis);
  const baseTrip = (tripDeadlineRows || []).find((r) => r.week === baseWeek);
  const effectiveConfirmDeadline =
    inschrijving.uiterste_bevestigingsdatum ||
    exactTrip?.uiterste_bevestigingsdatum ||
    baseTrip?.uiterste_bevestigingsdatum ||
    '2026-12-03T21:00:00+01:00';
  const effectivePaymentDeadline =
    inschrijving.uiterste_betaaldatum ||
    exactTrip?.uiterste_betaaldatum ||
    baseTrip?.uiterste_betaaldatum ||
    '2026-12-05T20:00:00+01:00';

  return jsonResponse(req, {
    activeMode,
    transaction: {
      reference_token: typedBetaling.reference_token,
      mollie_payment_id: typedBetaling.mollie_payment_id,
      mollie_mode: typedBetaling.mollie_mode,
      payment_type: typedBetaling.payment_type,
      bedrag: Number(typedBetaling.bedrag),
      refunded_amount: Number(typedBetaling.refunded_amount || 0),
      status: typedBetaling.status,
      method: typedBetaling.method,
      paid_at: typedBetaling.paid_at,
      checkout_url: typedBetaling.status === 'open' ? typedBetaling.checkout_url : null,
    },
    participant: {
      found: true,
      id: inschrijving.id,
      naam: String(inschrijving.naam || '').trim(),
      toegewezen_reis: inschrijving.toegewezen_reis,
      expeditie_datum: getBaseExpeditionDate(String(inschrijving.toegewezen_reis || '')),
      totaal_bedrag: totaal,
      betaald_bedrag: Number(inschrijving.betaald_bedrag ?? 0),
      openstaand_bedrag: Math.max(totaal - Number(inschrijving.betaald_bedrag ?? 0), 0),
      betaling_status: inschrijving.betaling_status,
      betaaldatum: inschrijving.betaaldatum,
      mollie_transactienummer: inschrijving.mollie_transactienummer,
      test_betaald_bedrag: Number(inschrijving.test_betaald_bedrag ?? 0),
      test_openstaand_bedrag: Math.max(totaal - Number(inschrijving.test_betaald_bedrag ?? 0), 0),
      test_betaling_status: inschrijving.test_betaling_status,
      test_betaaldatum: inschrijving.test_betaaldatum,
      test_mollie_transactienummer: inschrijving.test_mollie_transactienummer,
      active_betaald_bedrag: effectivePaid,
      active_openstaand_bedrag: Math.max(totaal - effectivePaid, 0),
      active_betaling_status: effectiveStatus,
      active_betaaldatum: effectivePaidDate,
      active_mollie_transactienummer: effectiveMollieId,
      uiterste_bevestigingsdatum: effectiveConfirmDeadline,
      uiterste_betaaldatum: effectivePaymentDeadline,
      uiterste_resterende_betaaldatum:
        inschrijving.uiterste_resterende_betaaldatum ||
        calculateRemainingPaymentDeadline(inschrijving.toegewezen_reis),
      bevestiging_voorwaarden_akkoord: Boolean(inschrijving.bevestiging_voorwaarden_akkoord),
      bevestiging_voorwaarden_datum: inschrijving.bevestiging_voorwaarden_datum,
      bevestiging_voorwaarden_versie: inschrijving.bevestiging_voorwaarden_versie,
      gekozen_betaaloptie: inschrijving.gekozen_betaaloptie,
      reis_bevestigd: Boolean(inschrijving.reis_bevestigd),
      reis_bevestigd_datum: inschrijving.reis_bevestigd_datum,
      prijs_bevestigd: Boolean(inschrijving.prijs_bevestigd),
      geannuleerd: Boolean(inschrijving.geannuleerd),
      geannuleerd_datum: inschrijving.geannuleerd_datum,
    },
  });
}
