import { supabase, supabaseAnonKey, supabaseUrl } from '@/lib/supabase';
import type {
  BetalingTransaction,
  DeelnemerBevestigingLookup,
  MollieMode,
  MollieTransactionStatus,
  PaymentType,
} from '@/types/inschrijving';

const FUNCTIONS_BASE = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1`;

export interface CreateMolliePaymentParams {
  inschrijvingId: string;
  voornaam: string;
  achternaam: string;
  email: string;
  paymentType: PaymentType;
}

export interface CreateMolliePaymentResult {
  checkoutUrl: string;
  referenceToken: string;
  molliePaymentId: string;
  amount: number;
  mode: MollieMode;
  reused?: boolean;
}

export interface MolliePaymentStatusResult {
  activeMode: MollieMode;
  transaction: {
    reference_token: string;
    mollie_payment_id: string | null;
    mollie_mode: MollieMode;
    payment_type: PaymentType;
    bedrag: number;
    refunded_amount: number;
    status: MollieTransactionStatus;
    method: string | null;
    paid_at: string | null;
    checkout_url?: string | null;
  };
  participant: DeelnemerBevestigingLookup;
}

async function callEdgeFunction<T>(
  functionName: string,
  body: Record<string, unknown>,
  useUserSessionJwt = false
): Promise<{ data: T | null; error: Error | null }> {
  try {
    let bearerToken = supabaseAnonKey;
    if (useUserSessionJwt) {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session?.access_token) {
        return { data: null, error: new Error('Admin-sessie verlopen. Log opnieuw in.') };
      }
      bearerToken = sessionData.session.access_token;
    }

    const response = await fetch(`${FUNCTIONS_BASE}/${functionName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(body),
    });

    const json = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        json?.error || `Serverfout (${response.status}) bij aanroepen van ${functionName}.`;
      return { data: null, error: new Error(message) };
    }

    return { data: json as T, error: null };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err : new Error('Netwerkfout bij verbinden met betaalserver.'),
    };
  }
}

/**
 * Vraagt aan de server of Mollie momenteel in 'test' of 'live' modus draait
 * (en of MOLLIE_API_KEY al ingesteld is).
 */
export async function getActiveMollieMode(): Promise<{
  activeMode: MollieMode | null;
  configured: boolean;
  error?: string;
}> {
  const { data, error } = await callEdgeFunction<{ activeMode: MollieMode }>(
    'mollie-payment-status',
    { modeOnly: true }
  );

  if (error || !data?.activeMode) {
    return {
      activeMode: null,
      configured: false,
      error: error?.message || 'MOLLIE_API_KEY is nog niet geconfigureerd op de server.',
    };
  }

  return { activeMode: data.activeMode, configured: true };
}

/**
 * Start een beveiligde Mollie-betaling op de server.
 * Het bedrag wordt uitsluitend op de server uit de database gehaald.
 */
export async function createMolliePayment(
  params: CreateMolliePaymentParams
): Promise<{ data: CreateMolliePaymentResult | null; error: Error | null }> {
  return callEdgeFunction<CreateMolliePaymentResult>('mollie-create-payment', {
    ...params,
    origin: typeof window !== 'undefined' ? window.location.origin : 'https://plottwisttravel.be',
  });
}

/**
 * Controleert de werkelijke betaalstatus op de server via de Mollie API.
 * Markeert een betaling NOOIT zelf als betaald.
 */
export async function checkMolliePaymentStatus(
  paymentRef: string
): Promise<{ data: MolliePaymentStatusResult | null; error: Error | null }> {
  return callEdgeFunction<MolliePaymentStatusResult>('mollie-payment-status', {
    paymentRef,
  });
}

/**
 * Admin: Haal alle Mollie transacties op uit de `betalingen` tabel.
 */
export async function getAllBetalingen(): Promise<{
  data: BetalingTransaction[];
  error: Error | null;
}> {
  const { data, error } = await supabase
    .from('betalingen')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching betalingen:', error);
    return { data: [], error: new Error(error.message) };
  }

  return { data: (data || []) as BetalingTransaction[], error: null };
}

/**
 * Admin: Synchroniseer één specifieke Mollie-betaling met de Mollie API.
 */
export async function adminSyncSingleMolliePayment(
  molliePaymentId: string
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await callEdgeFunction(
    'mollie-admin-sync',
    { action: 'sync_payment', molliePaymentId },
    true
  );
  return { success: !error, error };
}

/**
 * Admin: Synchroniseer alle recente betalingen in de actieve Mollie-modus met de Mollie API.
 */
export async function adminSyncAllMolliePayments(): Promise<{
  synced: number;
  activeMode: MollieMode | null;
  error: Error | null;
}> {
  const { data, error } = await callEdgeFunction<{
    activeMode: MollieMode;
    synced: number;
    errors?: string[];
  }>('mollie-admin-sync', { action: 'sync_all' }, true);

  if (error || !data) {
    return { synced: 0, activeMode: null, error };
  }

  return { synced: data.synced, activeMode: data.activeMode, error: null };
}

export function getMollieTxStatusLabel(status: MollieTransactionStatus): string {
  switch (status) {
    case 'paid':
      return 'Betaald';
    case 'pending':
      return 'In verwerking';
    case 'authorized':
      return 'Geautoriseerd';
    case 'open':
      return 'Openstaand';
    case 'canceled':
      return 'Geannuleerd';
    case 'expired':
      return 'Verlopen';
    case 'failed':
      return 'Mislukt';
    case 'refunded':
      return 'Terugbetaald';
    case 'partially_refunded':
      return 'Gedeeltelijk terugbetaald';
    default:
      return status;
  }
}

export function getMollieTxStatusBadgeClass(status: MollieTransactionStatus): string {
  switch (status) {
    case 'paid':
      return 'bg-emerald-100 text-emerald-800 border-emerald-300';
    case 'pending':
    case 'authorized':
      return 'bg-sky-100 text-sky-800 border-sky-300';
    case 'open':
      return 'bg-gray-100 text-gray-700 border-gray-200';
    case 'canceled':
    case 'expired':
      return 'bg-amber-100 text-amber-900 border-amber-300';
    case 'failed':
      return 'bg-red-100 text-red-800 border-red-300';
    case 'refunded':
    case 'partially_refunded':
      return 'bg-purple-100 text-purple-900 border-purple-300';
    default:
      return 'bg-gray-100 text-gray-700 border-gray-200';
  }
}
