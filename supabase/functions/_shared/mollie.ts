import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export type MollieMode = 'test' | 'live';
export type PaymentType = 'voorschot' | 'volledig' | 'restbetaling';
export type LocalPaymentStatus =
  | 'open'
  | 'pending'
  | 'authorized'
  | 'paid'
  | 'canceled'
  | 'expired'
  | 'failed'
  | 'refunded'
  | 'partially_refunded';

export const ALLOWED_ORIGINS = [
  'https://plottwisttravel.be',
  'https://www.plottwisttravel.be',
  'http://localhost:5173',
  'http://localhost:4173',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
];

export const DEPOSIT_AMOUNT_EUR = 250.0;
export const DEFAULT_TRIP_PRICE_EUR = 450.0;

export function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allowOrigin =
    ALLOWED_ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
      ? origin
      : 'https://plottwisttravel.be';

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Vary': 'Origin',
  };
}

export function jsonResponse(
  req: Request,
  body: Record<string, unknown>,
  status = 200
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export function getSafeRedirectBaseUrl(req: Request, requestedOrigin?: string): string {
  const candidate = (requestedOrigin || req.headers.get('origin') || '').replace(/\/+$/, '');
  if (
    ALLOWED_ORIGINS.includes(candidate) ||
    /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(candidate)
  ) {
    return candidate;
  }
  return 'https://plottwisttravel.be';
}

export function getMollieConfig(): { apiKey: string; mode: MollieMode } {
  const apiKey = (Deno.env.get('MOLLIE_API_KEY') || '').trim();
  if (!apiKey) {
    throw new Error(
      'MOLLIE_API_KEY is niet ingesteld als geheime environment variable op de server.'
    );
  }
  if (apiKey.startsWith('test_')) {
    return { apiKey, mode: 'test' };
  }
  if (apiKey.startsWith('live_')) {
    return { apiKey, mode: 'live' };
  }
  throw new Error('MOLLIE_API_KEY heeft een ongeldig formaat (moet starten met test_ of live_).');
}

export function getSupabaseAdmin(): {
  supabase: SupabaseClient;
  supabaseUrl: string;
} {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase server environment variables ontbreken.');
  }
  return {
    supabase: createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
    supabaseUrl: supabaseUrl.replace(/\/+$/, ''),
  };
}

export function normalizeName(raw?: string | null): string {
  const cleaned = (raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return cleaned
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function getBaseExpeditionDate(toegewezenReis: string): string {
  return toegewezenReis.replace(/\s*\(Reis\s+\d+\)$/i, '').trim();
}

/**
 * Berekent de betaaldeadline voor de tweede helft (restbetaling):
 * - Februari-reizen (bv. 31 januari - 5 februari, 1 - 6 februari): 1 maand voor vertrek
 * - April- en overige reizen (bv. 28 maart - 2 april, 29 maart - 3 april, 5 - 10 april): 2 maanden voor vertrek
 */
export function calculateRemainingPaymentDeadline(expeditieDatum?: string | null): string {
  const lower = (expeditieDatum || '').toLowerCase();
  const isFeb = lower.includes('februari');
  const fallback = isFeb
    ? 'Uiterlijk 1 maand voor vertrek'
    : 'Uiterlijk 2 maanden voor vertrek';

  if (!expeditieDatum) return fallback;
  const clean = getBaseExpeditionDate(expeditieDatum).toLowerCase();

  const monthNames = [
    'januari',
    'februari',
    'maart',
    'april',
    'mei',
    'juni',
    'juli',
    'augustus',
    'september',
    'oktober',
    'november',
    'december',
  ];

  const match = clean.match(/^(\d{1,2})\s+([a-z]+)?\s*-\s*\d{1,2}\s+([a-z]+)/i);
  if (!match) return fallback;

  const startDay = parseInt(match[1], 10);
  const startMonthName = (match[2] || match[3] || '').toLowerCase();
  const startMonthIndex = monthNames.indexOf(startMonthName);
  if (startMonthIndex === -1) return fallback;

  const monthsBefore = isFeb ? 1 : 2;
  const startDate = new Date(2027, startMonthIndex, startDay);
  const dueDate = new Date(
    startDate.getFullYear(),
    startDate.getMonth() - monthsBefore,
    startDate.getDate()
  );

  return `${dueDate.getDate()} ${monthNames[dueDate.getMonth()]} ${dueDate.getFullYear()}`;
}

export interface MolliePaymentObject {
  id: string;
  mode: MollieMode;
  status: string;
  amount: {
    currency: string;
    value: string;
  };
  amountRefunded?: {
    currency: string;
    value: string;
  };
  amountRemaining?: {
    currency: string;
    value: string;
  };
  description?: string;
  method?: string | null;
  paidAt?: string | null;
  failedAt?: string | null;
  canceledAt?: string | null;
  expiresAt?: string | null;
  expiredAt?: string | null;
  metadata?: Record<string, unknown> | null;
  _links?: {
    checkout?: {
      href: string;
    };
  };
}

export async function fetchMolliePayment(
  apiKey: string,
  molliePaymentId: string
): Promise<MolliePaymentObject> {
  const res = await fetch(`https://api.mollie.com/v2/payments/${encodeURIComponent(molliePaymentId)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id) {
    const detail = data?.detail || data?.title || `HTTP ${res.status}`;
    throw new Error(`Mollie API fout bij ophalen betaling ${molliePaymentId}: ${detail}`);
  }
  return data as MolliePaymentObject;
}

export async function createMolliePayment(
  apiKey: string,
  payload: {
    amountValue: string;
    description: string;
    redirectUrl: string;
    webhookUrl: string;
    metadata: Record<string, string>;
    locale?: string;
  }
): Promise<MolliePaymentObject> {
  const res = await fetch('https://api.mollie.com/v2/payments', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      amount: {
        currency: 'EUR',
        value: payload.amountValue,
      },
      description: payload.description,
      redirectUrl: payload.redirectUrl,
      webhookUrl: payload.webhookUrl,
      locale: payload.locale || 'nl_BE',
      metadata: payload.metadata,
    }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id) {
    const detail = data?.detail || data?.title || `HTTP ${res.status}`;
    throw new Error(`Mollie API fout bij aanmaken betaling: ${detail}`);
  }
  return data as MolliePaymentObject;
}

export function deriveEffectivePaymentStatus(molliePayment: MolliePaymentObject): {
  status: LocalPaymentStatus;
  refundedAmount: number;
} {
  const totalAmount = Number(molliePayment.amount?.value || 0);
  const refundedAmount = Number(molliePayment.amountRefunded?.value || 0);
  const rawStatus = (molliePayment.status || 'open').toLowerCase();

  if (rawStatus === 'paid' && refundedAmount > 0) {
    if (refundedAmount >= totalAmount - 0.005) {
      return { status: 'refunded', refundedAmount: Number(refundedAmount.toFixed(2)) };
    }
    return { status: 'partially_refunded', refundedAmount: Number(refundedAmount.toFixed(2)) };
  }

  const validStatuses: LocalPaymentStatus[] = [
    'open',
    'pending',
    'authorized',
    'paid',
    'canceled',
    'expired',
    'failed',
  ];
  const mapped: LocalPaymentStatus = validStatuses.includes(rawStatus as LocalPaymentStatus)
    ? (rawStatus as LocalPaymentStatus)
    : 'open';

  return { status: mapped, refundedAmount: Number(refundedAmount.toFixed(2)) };
}

export interface BetalingRow {
  id: string;
  reference_token: string;
  inschrijving_id: string;
  deelnemer_naam: string;
  deelnemer_email: string;
  toegewezen_reis: string;
  mollie_payment_id: string | null;
  mollie_mode: MollieMode;
  payment_type: PaymentType;
  bedrag: number;
  status: LocalPaymentStatus;
  refunded_amount: number;
  method: string | null;
  checkout_url: string | null;
  paid_at: string | null;
  webhook_event_count: number;
}

/**
 * Haalt de echte betaalstatus rechtstreeks op bij de Mollie API, valideert metadata/bedrag/modus,
 * voorkomt dubbele verwerking via `mollie_webhook_logs`, werkt `betalingen` bij en voert
 * de atomaire `reconcile_inschrijving_betaling` uit.
 */
export async function syncBetalingWithMollie(
  supabase: SupabaseClient,
  apiKey: string,
  betaling: BetalingRow,
  source: 'webhook' | 'return_check' | 'admin_sync'
): Promise<{
  payment: BetalingRow;
  reconciled: Record<string, unknown>;
  duplicate: boolean;
  mollieCheckoutUrl: string | null;
}> {
  if (!betaling.mollie_payment_id) {
    throw new Error('Betaling heeft nog geen Mollie transactie-ID.');
  }

  const molliePayment = await fetchMolliePayment(apiKey, betaling.mollie_payment_id);

  // Strenge server-side controles: modus, deelnemer-koppeling en bedrag moeten kloppen
  if (molliePayment.mode !== betaling.mollie_mode) {
    throw new Error(
      `Modus-mismatch voor ${betaling.mollie_payment_id}: Mollie=${molliePayment.mode}, DB=${betaling.mollie_mode}`
    );
  }

  const metaInschrijvingId = molliePayment.metadata?.inschrijving_id;
  if (metaInschrijvingId && metaInschrijvingId !== betaling.inschrijving_id) {
    throw new Error(
      `Metadata inschrijving_id komt niet overeen voor ${betaling.mollie_payment_id}`
    );
  }

  const mollieAmount = Number(molliePayment.amount?.value || 0);
  if (Math.abs(mollieAmount - Number(betaling.bedrag)) > 0.01) {
    throw new Error(
      `Bedrag-mismatch voor ${betaling.mollie_payment_id}: Mollie=${mollieAmount}, DB=${betaling.bedrag}`
    );
  }

  const { status: effectiveStatus, refundedAmount } = deriveEffectivePaymentStatus(molliePayment);
  const dedupKey = `${betaling.mollie_payment_id}:${effectiveStatus}:${refundedAmount.toFixed(2)}`;

  // Probeer de transitie idempotent vast te leggen
  const { error: logError } = await supabase.from('mollie_webhook_logs').insert({
    mollie_payment_id: betaling.mollie_payment_id,
    mollie_mode: molliePayment.mode,
    previous_status: betaling.status,
    new_status: effectiveStatus,
    refunded_amount: refundedAmount,
    dedup_key: dedupKey,
    source,
    payload_summary: {
      mollie_status: molliePayment.status,
      method: molliePayment.method || null,
      amount: molliePayment.amount,
      amountRefunded: molliePayment.amountRefunded || null,
      paidAt: molliePayment.paidAt || null,
    },
  });

  const isDuplicateTransition = logError?.code === '23505';
  const alreadySyncedInRow =
    betaling.status === effectiveStatus &&
    Math.abs(Number(betaling.refunded_amount || 0) - refundedAmount) < 0.005;

  const nowIso = new Date().toISOString();
  let updatedRow = betaling;

  if (!isDuplicateTransition || !alreadySyncedInRow) {
    const updatePayload: Record<string, unknown> = {
      status: effectiveStatus,
      refunded_amount: refundedAmount,
      method: molliePayment.method || betaling.method,
      checkout_url: molliePayment._links?.checkout?.href || betaling.checkout_url,
      updated_at: nowIso,
      mollie_details: {
        status: molliePayment.status,
        mode: molliePayment.mode,
        method: molliePayment.method || null,
        amount: molliePayment.amount,
        amountRefunded: molliePayment.amountRefunded || null,
        paidAt: molliePayment.paidAt || null,
        failedAt: molliePayment.failedAt || null,
        canceledAt: molliePayment.canceledAt || null,
        expiredAt: molliePayment.expiredAt || null,
      },
    };

    if (source === 'webhook') {
      updatePayload.last_webhook_at = nowIso;
      updatePayload.webhook_event_count = (betaling.webhook_event_count || 0) + 1;
    }

    if (effectiveStatus === 'paid' || effectiveStatus === 'partially_refunded') {
      updatePayload.paid_at = molliePayment.paidAt || betaling.paid_at || nowIso;
    }
    if (effectiveStatus === 'failed') {
      updatePayload.failed_at = molliePayment.failedAt || nowIso;
    }
    if (effectiveStatus === 'canceled') {
      updatePayload.canceled_at = molliePayment.canceledAt || nowIso;
    }
    if (effectiveStatus === 'expired') {
      updatePayload.expired_at = molliePayment.expiredAt || nowIso;
    }
    if (effectiveStatus === 'refunded' || effectiveStatus === 'partially_refunded') {
      updatePayload.refunded_at = nowIso;
    }

    const { data: savedRow, error: updateError } = await supabase
      .from('betalingen')
      .update(updatePayload)
      .eq('id', betaling.id)
      .select('*')
      .single();

    if (updateError) {
      throw new Error(`Kon betaling niet bijwerken: ${updateError.message}`);
    }
    updatedRow = savedRow as BetalingRow;
  }

  // Reconcilieer altijd atomair (wiskundig idempotent: sommeert uit `betalingen`)
  const { data: reconciled, error: reconcileError } = await supabase.rpc(
    'reconcile_inschrijving_betaling',
    {
      p_inschrijving_id: betaling.inschrijving_id,
      p_mode: betaling.mollie_mode,
    }
  );

  if (reconcileError) {
    throw new Error(`Reconciliatie mislukt: ${reconcileError.message}`);
  }

  return {
    payment: updatedRow,
    reconciled: (reconciled || {}) as Record<string, unknown>,
    duplicate: isDuplicateTransition && alreadySyncedInRow,
    mollieCheckoutUrl: molliePayment._links?.checkout?.href || null,
  };
}
