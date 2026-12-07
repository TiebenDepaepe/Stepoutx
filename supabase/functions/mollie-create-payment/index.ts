import {
  DEPOSIT_AMOUNT_EUR,
  DEFAULT_TRIP_PRICE_EUR,
  calculateRemainingPaymentDeadline,
  createMolliePayment,
  getBaseExpeditionDate,
  getCorsHeaders,
  getMollieConfig,
  getSafeRedirectBaseUrl,
  getSupabaseAdmin,
  jsonResponse,
  normalizeName,
  syncBetalingWithMollie,
  type BetalingRow,
  type PaymentType,
} from '../_shared/mollie.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Gebruik POST.' }, 405);
  }

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse(req, { error: 'Ongeldige aanvraag.' }, 400);
    }

    const inschrijvingId = String(body.inschrijvingId || '').trim();
    const voornaam = String(body.voornaam || '').trim();
    const achternaam = String(body.achternaam || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const paymentType = String(body.paymentType || '').trim() as PaymentType;
    const requestedOrigin = body.origin ? String(body.origin) : undefined;

    if (!inschrijvingId || !voornaam || !achternaam || !email) {
      return jsonResponse(
        req,
        { error: 'Vul je voornaam, achternaam en e-mailadres in om te kunnen betalen.' },
        400
      );
    }

    if (!['voorschot', 'volledig', 'restbetaling'].includes(paymentType)) {
      return jsonResponse(
        req,
        { error: 'Ongeldige betaaloptie. Kies voorschot, volledig of restbetaling.' },
        400
      );
    }

    const { apiKey, mode } = getMollieConfig();
    const { supabase, supabaseUrl } = getSupabaseAdmin();

    // 1. Haal inschrijving op en controleer deelnemer-identiteit & selectie op de server
    const { data: inschrijving, error: fetchError } = await supabase
      .from('inschrijvingen')
      .select('*')
      .eq('id', inschrijvingId)
      .single();

    if (fetchError || !inschrijving) {
      return jsonResponse(req, { error: 'Inschrijving niet gevonden.' }, 404);
    }

    const fullName = normalizeName(`${voornaam} ${achternaam}`);
    const reversedName = normalizeName(`${achternaam} ${voornaam}`);
    const dbName = normalizeName(inschrijving.naam);

    if (dbName !== fullName && dbName !== reversedName) {
      return jsonResponse(req, { error: 'Naam komt niet overeen met de inschrijving.' }, 403);
    }

    // Controleer e-mailadres eerst direct op deze rij (snelst), met fallback op andere inschrijvingen van dezelfde persoon
    let emailMatches = String(inschrijving.email || '').trim().toLowerCase() === email;
    if (!emailMatches) {
      const { data: sameEmailRows } = await supabase
        .from('inschrijvingen')
        .select('naam, email')
        .ilike('email', email);

      emailMatches = (sameEmailRows || []).some(
        (row) => normalizeName(row.naam) === dbName
      );
    }

    if (!emailMatches) {
      return jsonResponse(
        req,
        { error: 'E-mailadres komt niet overeen met de inschrijving.' },
        403
      );
    }

    const toegewezenReis = String(inschrijving.toegewezen_reis || '').trim();
    if (!toegewezenReis) {
      return jsonResponse(
        req,
        { error: 'Je bent nog niet geselecteerd voor een expeditie.' },
        403
      );
    }

    if (inschrijving.geannuleerd) {
      return jsonResponse(
        req,
        { error: 'Deze inschrijving is geannuleerd en kan niet betaald worden.' },
        400
      );
    }

    if (!inschrijving.reis_bevestigd || !inschrijving.bevestiging_voorwaarden_akkoord) {
      return jsonResponse(
        req,
        {
          error:
            'Bevestig eerst je reis en aanvaard de algemene voorwaarden vooraleer je kan betalen.',
        },
        400
      );
    }

    // 2. Haal reisprijs (indien nodig) en bestaande betalingen parallel op voor snellere doorsturing naar Mollie
    const baseWeek = getBaseExpeditionDate(toegewezenReis);
    const [tripRowsRes, existingPaymentsRes] = await Promise.all([
      inschrijving.totaal_bedrag != null
        ? Promise.resolve({ data: null })
        : supabase
            .from('reis_begeleiders')
            .select('week, reis_prijs')
            .in('week', [toegewezenReis, baseWeek]),
      supabase
        .from('betalingen')
        .select('*')
        .eq('mollie_mode', mode)
        .or(`inschrijving_id.eq.${inschrijving.id},toegewezen_reis.eq."${toegewezenReis.replace(/"/g, '\\"')}"`)
        .order('created_at', { ascending: false }),
    ]);

    const tripRows = tripRowsRes.data || [];
    const exactTrip = tripRows.find((r) => r.week === toegewezenReis);
    const baseTrip = tripRows.find((r) => r.week === baseWeek);
    const tripPriceFromTable = exactTrip?.reis_prijs ?? baseTrip?.reis_prijs ?? null;

    const totalPrice = Number(
      inschrijving.totaal_bedrag ?? tripPriceFromTable ?? DEFAULT_TRIP_PRICE_EUR
    );

    if (!Number.isFinite(totalPrice) || totalPrice <= 0) {
      return jsonResponse(req, { error: 'Ongeldige reisprijs in de database.' }, 500);
    }

    // 3. Synchroniseer eventuele open/pending betalingen parallel met Mollie om dubbele betalingen uit te sluiten
    const personPayments = ((existingPaymentsRes.data || []) as BetalingRow[]).filter(
      (b) => b.inschrijving_id === inschrijving.id || normalizeName(b.deelnemer_naam) === dbName
    );

    const syncedPayments: BetalingRow[] = await Promise.all(
      personPayments.map(async (tx) => {
        if (tx.mollie_payment_id && ['open', 'pending', 'authorized'].includes(tx.status)) {
          try {
            const result = await syncBetalingWithMollie(supabase, apiKey, tx, 'return_check');
            return result.payment;
          } catch (syncErr) {
            console.warn('Kon open betaling niet synchroniseren:', syncErr);
            return tx;
          }
        }
        return tx;
      })
    );

    // Bereken het exacte reeds betaalde bedrag (netto na eventuele terugbetalingen)
    const netPaid = Number(
      syncedPayments
        .reduce((sum, tx) => {
          if (['paid', 'partially_refunded', 'refunded'].includes(tx.status)) {
            return sum + Math.max(Number(tx.bedrag) - Number(tx.refunded_amount || 0), 0);
          }
          return sum;
        }, 0)
        .toFixed(2)
    );

    const openstaandBedrag = Number(Math.max(totalPrice - netPaid, 0).toFixed(2));

    if (openstaandBedrag <= 0.005) {
      return jsonResponse(
        req,
        {
          error: 'Je hebt het volledige bedrag voor deze expeditie al betaald.',
          alreadyPaid: true,
        },
        409
      );
    }

    // Blokkeer als er al een betaling in verwerking (pending/authorized) is
    const pendingTx = syncedPayments.find((tx) => ['pending', 'authorized'].includes(tx.status));
    if (pendingTx) {
      return jsonResponse(
        req,
        {
          error:
            'Er is momenteel al een betaling in verwerking bij Mollie. Wacht enkele minuten en ververs deze pagina om dubbele betaling te voorkomen.',
          pendingPaymentId: pendingTx.mollie_payment_id,
          referenceToken: pendingTx.reference_token,
        },
        409
      );
    }

    // 4. Bepaal het exacte te betalen bedrag op de server
    let amountToCharge = 0;
    let paymentLabel = '';

    if (paymentType === 'voorschot') {
      if (netPaid >= DEPOSIT_AMOUNT_EUR - 0.01) {
        return jsonResponse(
          req,
          {
            error:
              'Je voorschot is al betaald. Je kan nu enkel nog het resterende bedrag betalen.',
          },
          400
        );
      }
      amountToCharge = Math.min(DEPOSIT_AMOUNT_EUR, openstaandBedrag);
      paymentLabel = 'Voorschot';
    } else if (paymentType === 'volledig') {
      if (netPaid > 0) {
        return jsonResponse(
          req,
          {
            error:
              'Je hebt al een deel betaald. Kies voor het betalen van het resterende bedrag.',
          },
          400
        );
      }
      amountToCharge = openstaandBedrag;
      paymentLabel = 'Volledig bedrag';
    } else {
      // restbetaling
      if (netPaid <= 0) {
        return jsonResponse(
          req,
          {
            error:
              'Er is nog geen voorschot geregistreerd. Kies voor voorschot (€250) of volledig bedrag (€450).',
          },
          400
        );
      }
      amountToCharge = openstaandBedrag;
      paymentLabel = 'Restbetaling';
    }

    amountToCharge = Number(amountToCharge.toFixed(2));
    const amountValue = amountToCharge.toFixed(2);

    // 5. Hergebruik een nog openstaande Mollie-betaling voor exact hetzelfde type & bedrag
    //    (voorkomt dubbele open transacties als iemand tweemaal klikt of terugkeert)
    const reusableOpenTx = syncedPayments.find(
      (tx) =>
        tx.status === 'open' &&
        tx.payment_type === paymentType &&
        Math.abs(Number(tx.bedrag) - amountToCharge) < 0.01 &&
        Boolean(tx.checkout_url)
    );

    if (reusableOpenTx && reusableOpenTx.checkout_url) {
      return jsonResponse(req, {
        checkoutUrl: reusableOpenTx.checkout_url,
        referenceToken: reusableOpenTx.reference_token,
        molliePaymentId: reusableOpenTx.mollie_payment_id,
        amount: amountToCharge,
        mode,
        reused: true,
      });
    }

    // 6. Maak eerst een unieke betaling-rij met reference_token aan (zodat redirectUrl & metadata exact kloppen)
    const referenceToken = crypto.randomUUID();
    const redirectBaseUrl = getSafeRedirectBaseUrl(req, requestedOrigin);
    // Gebruik een schone URL zonder '#' zodat Mollie en mobiele bankapps (Bancontact/iDEAL) altijd betrouwbaar terugsturen
    const redirectUrl = `${redirectBaseUrl}/?payment_ref=${referenceToken}`;
    const webhookUrl = `${supabaseUrl}/functions/v1/mollie-webhook`;
    const description = `PlotTwist ${baseWeek} - ${paymentLabel} - ${String(inschrijving.naam).trim()}`;

    const molliePayment = await createMolliePayment(apiKey, {
      amountValue,
      description,
      redirectUrl,
      webhookUrl,
      metadata: {
        inschrijving_id: inschrijving.id,
        reference_token: referenceToken,
        toegewezen_reis: toegewezenReis,
        payment_type: paymentType,
        deelnemer_naam: String(inschrijving.naam).trim(),
        deelnemer_email: email,
        app_mode: mode,
      },
    });

    const checkoutUrl = molliePayment._links?.checkout?.href;
    if (!checkoutUrl) {
      throw new Error('Mollie gaf geen betaal-URL (checkoutUrl) terug.');
    }

    // Sla transactie op in `public.betalingen`
    const { error: insertError } = await supabase.from('betalingen').insert({
      reference_token: referenceToken,
      inschrijving_id: inschrijving.id,
      deelnemer_naam: String(inschrijving.naam).trim(),
      deelnemer_email: email,
      toegewezen_reis: toegewezenReis,
      mollie_payment_id: molliePayment.id,
      mollie_mode: molliePayment.mode,
      payment_type: paymentType,
      bedrag: amountToCharge,
      valuta: 'EUR',
      status: 'open',
      refunded_amount: 0.0,
      description,
      checkout_url: checkoutUrl,
      mollie_details: {
        status: molliePayment.status,
        mode: molliePayment.mode,
        amount: molliePayment.amount,
        expiresAt: molliePayment.expiresAt || null,
      },
    });

    if (insertError) {
      console.error('Fout bij opslaan betaling in DB:', insertError);
      return jsonResponse(
        req,
        { error: 'Betaling kon niet worden geregistreerd in de database.' },
        500
      );
    }

    // Werk gekozen_betaaloptie enkel bij in LIVE-modus zodat testbetalingen nooit echte inschrijvingsvelden wijzigen
    if (mode === 'live') {
      const remainingDeadline =
        inschrijving.uiterste_resterende_betaaldatum ||
        calculateRemainingPaymentDeadline(toegewezenReis);

      await supabase
        .from('inschrijvingen')
        .update({
          gekozen_betaaloptie: paymentType === 'voorschot' ? 'voorschot' : 'volledig',
          uiterste_resterende_betaaldatum: remainingDeadline,
          totaal_bedrag: totalPrice,
        })
        .eq('id', inschrijving.id);
    }

    return jsonResponse(req, {
      checkoutUrl,
      referenceToken,
      molliePaymentId: molliePayment.id,
      amount: amountToCharge,
      mode: molliePayment.mode,
      reused: false,
    });
  } catch (err) {
    console.error('mollie-create-payment error:', err);
    const message =
      err instanceof Error
        ? err.message
        : 'Er ging iets mis bij het starten van de Mollie-betaling.';
    return jsonResponse(req, { error: message }, 500);
  }
});
