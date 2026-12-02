import {
  getMollieConfig,
  getSupabaseAdmin,
  syncBetalingWithMollie,
  type BetalingRow,
} from '../_shared/mollie.ts';

/**
 * Mollie Webhook Endpoint
 * Mollie stuurt een POST met `application/x-www-form-urlencoded` body: `id=tr_xxxxxxxxxx`.
 * Wij vertrouwen NOOIT op parameters uit de request: we halen de werkelijke status
 * altijd rechtstreeks op bij de Mollie Payments API met onze geheime server-side MOLLIE_API_KEY.
 */
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    let paymentId = '';
    const contentType = req.headers.get('content-type') || '';

    if (contentType.includes('application/x-www-form-urlencoded')) {
      const text = await req.text();
      const params = new URLSearchParams(text);
      paymentId = (params.get('id') || '').trim();
    } else if (contentType.includes('application/json')) {
      const body = await req.json().catch(() => null);
      paymentId = String(body?.id || '').trim();
    } else {
      const text = await req.text();
      const params = new URLSearchParams(text);
      paymentId = (params.get('id') || '').trim();
    }

    // Valideer Mollie payment ID formaat
    if (!/^tr_[a-zA-Z0-9]+$/.test(paymentId)) {
      console.warn('Ongeldig Mollie payment ID ontvangen op webhook:', paymentId);
      return new Response('Bad Request', { status: 400 });
    }

    const { apiKey, mode } = getMollieConfig();
    const { supabase } = getSupabaseAdmin();

    // Zoek de gekoppelde betaling in onze database
    const { data: betaling, error: findError } = await supabase
      .from('betalingen')
      .select('*')
      .eq('mollie_payment_id', paymentId)
      .maybeSingle();

    if (findError) {
      console.error('Databasefout bij opzoeken webhook betaling:', findError);
      // 500 zorgt ervoor dat Mollie de webhook later automatisch opnieuw probeert
      return new Response('Database Error', { status: 500 });
    }

    if (!betaling) {
      // Per Mollie documentatie: geef 200 OK bij onbekend ID zodat geen info lekt en Mollie niet eindeloos retry't
      console.warn('Webhook ontvangen voor onbekende Mollie betaling:', paymentId);
      return new Response('OK', { status: 200 });
    }

    const typedBetaling = betaling as BetalingRow;

    // Voorkom kruisbestuiving tussen test- en live-omgeving
    if (typedBetaling.mollie_mode !== mode) {
      console.warn(
        `Webhook genegeerd wegens modusverschil: betaling=${typedBetaling.mollie_mode}, server=${mode}`
      );
      return new Response('OK', { status: 200 });
    }

    // Haal werkelijke status op bij Mollie API, voorkom dubbele verwerking, update DB atomair
    const result = await syncBetalingWithMollie(supabase, apiKey, typedBetaling, 'webhook');

    console.log(
      `Mollie webhook verwerkt: ${paymentId} (${typedBetaling.mollie_mode}) -> ${result.payment.status} (duplicate=${result.duplicate})`
    );

    return new Response('OK', { status: 200 });
  } catch (err) {
    console.error('mollie-webhook fout:', err);
    return new Response('Internal Server Error', { status: 500 });
  }
});
