import {
  getCorsHeaders,
  getMollieConfig,
  getSupabaseAdmin,
  jsonResponse,
  syncBetalingWithMollie,
  type BetalingRow,
} from '../_shared/mollie.ts';

/**
 * Beveiligd Admin-endpoint voor het Administratiedashboard.
 * Vereist een geldig Supabase Admin JWT token.
 * - Geeft de huidige actieve Mollie-modus terug ('test' of 'live')
 * - Kan één specifieke Mollie-betaling of alle recente betalingen in de actieve modus
 *   rechtstreeks synchroniseren met de Mollie API (bijv. om terugbetalingen te verwerken).
 */
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Gebruik POST.' }, 405);
  }

  try {
    const authHeader = req.headers.get('authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!jwt) {
      return jsonResponse(req, { error: 'Niet geautoriseerd.' }, 401);
    }

    const { supabase } = getSupabaseAdmin();
    const { data: userData, error: authError } = await supabase.auth.getUser(jwt);
    if (authError || !userData?.user) {
      return jsonResponse(req, { error: 'Ongeldige of verlopen admin-sessie.' }, 401);
    }

    const { apiKey, mode } = getMollieConfig();
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || 'info');

    if (action === 'info') {
      return jsonResponse(req, {
        activeMode: mode,
        configured: true,
      });
    }

    if (action === 'sync_payment') {
      const molliePaymentId = String(body?.molliePaymentId || '').trim();
      if (!molliePaymentId) {
        return jsonResponse(req, { error: 'molliePaymentId ontbreekt.' }, 400);
      }

      const { data: betaling, error: fetchError } = await supabase
        .from('betalingen')
        .select('*')
        .eq('mollie_payment_id', molliePaymentId)
        .maybeSingle();

      if (fetchError || !betaling) {
        return jsonResponse(req, { error: 'Transactie niet gevonden.' }, 404);
      }

      const typed = betaling as BetalingRow;
      if (typed.mollie_mode !== mode) {
        return jsonResponse(
          req,
          {
            error: `Deze transactie is een ${typed.mollie_mode}-betaling, terwijl de server momenteel in ${mode}-modus staat.`,
          },
          400
        );
      }

      const result = await syncBetalingWithMollie(supabase, apiKey, typed, 'admin_sync');
      return jsonResponse(req, {
        activeMode: mode,
        synced: 1,
        payment: result.payment,
        reconciled: result.reconciled,
      });
    }

    if (action === 'sync_all') {
      const { data: payments, error: listError } = await supabase
        .from('betalingen')
        .select('*')
        .eq('mollie_mode', mode)
        .not('mollie_payment_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(100);

      if (listError) {
        return jsonResponse(req, { error: listError.message }, 500);
      }

      let syncedCount = 0;
      const errors: string[] = [];

      for (const tx of (payments || []) as BetalingRow[]) {
        try {
          await syncBetalingWithMollie(supabase, apiKey, tx, 'admin_sync');
          syncedCount += 1;
        } catch (err) {
          errors.push(
            `${tx.mollie_payment_id}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      return jsonResponse(req, {
        activeMode: mode,
        synced: syncedCount,
        errors,
      });
    }

    return jsonResponse(req, { error: 'Onbekende actie.' }, 400);
  } catch (err) {
    console.error('mollie-admin-sync fout:', err);
    const message = err instanceof Error ? err.message : 'Synchronisatie mislukt.';
    return jsonResponse(req, { error: message }, 500);
  }
});
