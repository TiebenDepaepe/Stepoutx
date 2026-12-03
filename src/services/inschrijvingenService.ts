import { supabase } from '@/lib/supabase';
import type { Inschrijving, BetalingStatus, DeelnemerBevestigingLookup } from '@/types/inschrijving';

const TABLE_NAME = 'inschrijvingen';
const STORAGE_BUCKET = 'uploads';

export interface InschrijvingenResponse {
  data: Inschrijving[] | null;
  error: Error | null;
}

export interface InschrijvingResponse {
  data: Inschrijving | null;
  error: Error | null;
}

// Cache for signed URLs to avoid regenerating them on every selection
const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();
const CACHE_BUFFER_MS = 5 * 60 * 1000; // 5 minutes buffer before expiry

/**
 * Get a signed URL for a stored file (for private buckets)
 * Uses caching to avoid regenerating URLs unnecessarily
 * Signed URLs are valid for 1 hour by default
 */
async function getSignedMediaUrl(filePath: string): Promise<string | null> {
  // Check cache first
  const cached = signedUrlCache.get(filePath);
  const now = Date.now();
  
  if (cached && cached.expiresAt > now + CACHE_BUFFER_MS) {
    return cached.url;
  }

  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(filePath, 3600); // 1 hour expiry

  if (error) {
    console.error('Error creating signed URL:', error);
    return null;
  }

  // Cache the new URL with expiry time
  const expiresAt = now + 3600 * 1000;
  signedUrlCache.set(filePath, { url: data.signedUrl, expiresAt });

  return data.signedUrl;
}

/**
 * Clear the signed URL cache (useful for logout or memory management)
 */
export function clearSignedUrlCache(): void {
  signedUrlCache.clear();
}

/**
 * Process inschrijving data to convert file paths to signed URLs
 * Only processes when file paths exist
 */
async function processInschrijving(data: Inschrijving): Promise<Inschrijving> {
  const [foto_url, video_url] = await Promise.all([
    data.foto_url ? getSignedMediaUrl(data.foto_url) : null,
    data.video_url ? getSignedMediaUrl(data.video_url) : null,
  ]);

  return {
    ...data,
    foto_url,
    video_url,
  };
}

/**
 * Fetch all inschrijvingen ordered by creation date (newest first)
 * NOTE: This does NOT include signed URLs for media files to save egress.
 * Use getInschrijvingWithMedia() when you need the actual media URLs.
 */
export async function getAllInschrijvingen(): Promise<InschrijvingenResponse> {
  const { data, error } = await supabase
    .from(TABLE_NAME)
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching inschrijvingen:', error);
    return { data: null, error: new Error(error.message) };
  }

  // Return data WITHOUT processing media URLs - the list view doesn't need them
  // This significantly reduces egress since we don't hit storage for every item
  return { data, error: null };
}

/**
 * Fetch a single inschrijving with media URLs generated
 * Use this when viewing a single registration's details
 */
export async function getInschrijvingWithMedia(inschrijving: Inschrijving): Promise<Inschrijving> {
  return processInschrijving(inschrijving);
}

/**
 * Fetch a single inschrijving by ID with media URLs
 * Uses caching to avoid regenerating URLs unnecessarily
 */
export async function getInschrijvingById(id: string): Promise<InschrijvingResponse> {
  const { data, error } = await supabase
    .from(TABLE_NAME)
    .select('*')
    .eq('id', id)
    .single();

  if (error) {
    console.error('Error fetching inschrijving:', error);
    return { data: null, error: new Error(error.message) };
  }

  // Convert file paths to signed URLs with caching
  const processedData = data ? await processInschrijving(data) : null;

  return { data: processedData, error: null };
}

/**
 * Update the status of an inschrijving
 * Note: This requires the 'status' column to exist in the table
 */
export async function updateInschrijvingStatus(
  id: string, 
  status: NonNullable<Inschrijving['status']>
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await supabase
    .from(TABLE_NAME)
    .update({ status })
    .eq('id', id);

  if (error) {
    console.error('Error updating status:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Add or update notes for an inschrijving
 * Note: This requires the 'notities' column to exist in the table
 */
export async function updateInschrijvingNotities(
  id: string, 
  notities: string
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await supabase
    .from(TABLE_NAME)
    .update({ notities })
    .eq('id', id);

  if (error) {
    console.error('Error updating notities:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

export async function updateInschrijvingNotitiesForIds(
  ids: string[],
  notities: string
): Promise<{ success: boolean; error: Error | null }> {
  if (ids.length === 0) return { success: true, error: null };

  const { error } = await supabase
    .from(TABLE_NAME)
    .update({ notities })
    .in('id', ids);

  if (error) {
    console.error('Error updating notities for ids:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

export interface AssignedRowDeadlineUpdate {
  id: string;
  uiterste_bevestigingsdatum?: string | null;
  betaling_status?: string | null;
}

/**
 * Assign one or more inschrijvingen to a trip week (or pass null to unassign).
 * Preserves the original beschikbaarheid array.
 * DB trigger automatically sets uiterste_bevestigingsdatum (+24h) for newly assigned unconfirmed participants.
 */
export async function updateInschrijvingenToegewezenReis(
  ids: string[],
  toegewezen_reis: string | null
): Promise<{
  success: boolean;
  error: Error | null;
  updatedRows?: AssignedRowDeadlineUpdate[];
}> {
  if (ids.length === 0) {
    return { success: true, error: null, updatedRows: [] };
  }

  // Wanneer iemand definitief in een reis wordt geplaatst, haal diegene uit een eventuele wachtrij
  const updatePayload = toegewezen_reis
    ? { toegewezen_reis, wachtrij_reis: null }
    : { toegewezen_reis: null };

  const { data, error } = await supabase
    .from(TABLE_NAME)
    .update(updatePayload)
    .in('id', ids)
    .select('id, uiterste_bevestigingsdatum, betaling_status');

  if (error) {
    console.error('Error updating toegewezen_reis:', error);
    return { success: false, error: new Error(error.message) };
  }

  return {
    success: true,
    error: null,
    updatedRows: (data as AssignedRowDeadlineUpdate[]) || [],
  };
}

/**
 * Place one or more inschrijvingen on the waiting list (wachtrij) for a trip week (or pass null to remove from waitlist).
 */
export async function updateInschrijvingenWachtrijReis(
  ids: string[],
  wachtrij_reis: string | null
): Promise<{ success: boolean; error: Error | null }> {
  if (ids.length === 0) {
    return { success: true, error: null };
  }

  const updatePayload = wachtrij_reis
    ? { wachtrij_reis, toegewezen_reis: null }
    : { wachtrij_reis: null };

  const { error } = await supabase
    .from(TABLE_NAME)
    .update(updatePayload)
    .in('id', ids);

  if (error) {
    console.error('Error updating wachtrij_reis:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Set green/orange/red evaluation dot ('groen' | 'oranje' | 'rood' | null) for one or more inschrijvingen.
 */
export async function updateInschrijvingenBeoordelingKleur(
  ids: string[],
  beoordeling_kleur: 'groen' | 'oranje' | 'rood' | null
): Promise<{ success: boolean; error: Error | null }> {
  if (ids.length === 0) {
    return { success: true, error: null };
  }

  const { error } = await supabase
    .from(TABLE_NAME)
    .update({ beoordeling_kleur })
    .in('id', ids);

  if (error) {
    console.error('Error updating beoordeling_kleur:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Save notes for one or more inschrijvingen IDs (e.g. deduplicated person rows).
 */
export async function updateInschrijvingenNotitiesBulk(
  ids: string[],
  notities: string
): Promise<{ success: boolean; error: Error | null }> {
  if (ids.length === 0) {
    return { success: true, error: null };
  }

  const { error } = await supabase
    .from(TABLE_NAME)
    .update({ notities })
    .in('id', ids);

  if (error) {
    console.error('Error updating notities bulk:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Fetch all saved trip leaders (begeleiders) per week.
 */
export async function getAllReisBegeleiders(): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from('reis_begeleiders')
    .select('week, begeleider');

  if (error || !data) {
    console.warn('Error fetching reis_begeleiders:', error);
    return {};
  }

  const map: Record<string, string> = {};
  for (const row of data as Array<{ week: string; begeleider: string }>) {
    map[row.week] = row.begeleider || '';
  }
  return map;
}

/**
 * Save or update the trip leader (begeleider) for a given week.
 */
export async function saveReisBegeleider(
  week: string,
  begeleider: string
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await supabase
    .from('reis_begeleiders')
    .upsert({ week, begeleider: begeleider.trim(), updated_at: new Date().toISOString() }, { onConflict: 'week' });

  if (error) {
    console.error('Error saving reis_begeleider:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Fetch all saved trip notes (notities) per week/trip.
 */
export async function getAllReisNotities(): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from('reis_begeleiders')
    .select('week, notities');

  if (error || !data) {
    console.warn('Error fetching reis_notities:', error);
    return {};
  }

  const map: Record<string, string> = {};
  for (const row of data as Array<{ week: string; notities?: string | null }>) {
    map[row.week] = row.notities || '';
  }
  return map;
}

/**
 * Save or update the trip note (notities) for a given week/trip.
 */
export async function saveReisNotitie(
  week: string,
  notities: string
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await supabase
    .from('reis_begeleiders')
    .upsert({ week, notities, updated_at: new Date().toISOString() }, { onConflict: 'week' });

  if (error) {
    console.error('Error saving reis_notitie:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Delete a trip leader / extra trip slot entry from reis_begeleiders.
 */
export async function deleteReisBegeleider(
  week: string
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await supabase
    .from('reis_begeleiders')
    .delete()
    .eq('week', week);

  if (error) {
    console.error('Error deleting reis_begeleider:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Get status label in Dutch
 */
export function getStatusLabel(status: NonNullable<Inschrijving['status']>): string {
  const labels: Record<NonNullable<Inschrijving['status']>, string> = {
    'nieuw': 'Nieuw',
    'beoordeeld': 'Beoordeeld',
    'goedgekeurd': 'Goedgekeurd',
    'afgewezen': 'Afgewezen',
  };
  return labels[status];
}

/**
 * Get status color for UI
 */
export function getStatusColor(status: NonNullable<Inschrijving['status']>): string {
  const colors: Record<NonNullable<Inschrijving['status']>, string> = {
    'nieuw': 'bg-blue-100 text-blue-800 border-blue-200',
    'beoordeeld': 'bg-yellow-100 text-yellow-800 border-yellow-200',
    'goedgekeurd': 'bg-green-100 text-green-800 border-green-200',
    'afgewezen': 'bg-red-100 text-red-800 border-red-200',
  };
  return colors[status];
}

export const BETALING_STATUSSEN: BetalingStatus[] = [
  'Wacht op bevestiging',
  'Bevestigd (nog niet betaald)',
  'Algemene voorwaarden aanvaard',
  'Betaling in verwerking',
  'Voorschot betaald',
  'Volledig betaald',
  'Betaling mislukt',
  'Betaling geannuleerd',
  'Betaling verlopen',
  'Terugbetaald',
  'Gedeeltelijk terugbetaald',
  'Geannuleerd',
  'Betaaltermijn verstreken',
];

export type ClearParticipantStatusKey =
  | 'betaald_volledig'
  | 'betaald_voorschot'
  | 'akkoord_niet_betaald'
  | 'nog_niet_akkoord'
  | 'terugbetaald';

export interface ClearParticipantStatusInfo {
  key: ClearParticipantStatusKey;
  label: string;
  badgeClass: string;
  mollieSubNote?: string | null;
}

/**
 * Geeft één overduidelijke hoofdstatus terug voor in het Admin Dashboard:
 * - "Betaald volledig"
 * - "Betaald voorschot"
 * - "Akkoord maar niet betaald"
 * - "Nog niet akkoord"
 */
export function getClearParticipantStatus(
  item: Pick<Inschrijving, 'reis_bevestigd' | 'bevestiging_voorwaarden_akkoord'>,
  betaald: number,
  totaal: number,
  rawStatus?: BetalingStatus | string | null
): ClearParticipantStatusInfo {
  if (rawStatus === 'Terugbetaald' && betaald <= 0) {
    return {
      key: 'terugbetaald',
      label: 'Terugbetaald',
      badgeClass: 'bg-purple-100 text-purple-900 border border-purple-300',
    };
  }

  if ((betaald > 0 && betaald >= totaal - 0.01) || rawStatus === 'Volledig betaald') {
    return {
      key: 'betaald_volledig',
      label: 'Betaald volledig',
      badgeClass: 'bg-emerald-600 text-white border border-emerald-700',
    };
  }

  if (betaald > 0 || rawStatus === 'Voorschot betaald' || rawStatus === 'Gedeeltelijk terugbetaald') {
    return {
      key: 'betaald_voorschot',
      label: 'Betaald voorschot',
      badgeClass: 'bg-green-100 text-green-900 border border-green-400',
      mollieSubNote:
        rawStatus === 'Gedeeltelijk terugbetaald' ? 'Gedeeltelijk terugbetaald' : null,
    };
  }

  if (item.reis_bevestigd || item.bevestiging_voorwaarden_akkoord) {
    const mollieSubNote =
      rawStatus === 'Betaling verlopen'
        ? 'Mollie sessie verlopen'
        : rawStatus === 'Betaling geannuleerd'
          ? 'Mollie betaling afgebroken'
          : rawStatus === 'Betaling mislukt'
            ? 'Mollie betaling mislukt'
            : rawStatus === 'Betaling in verwerking'
              ? 'Betaling in verwerking'
              : null;

    return {
      key: 'akkoord_niet_betaald',
      label: 'Akkoord maar niet betaald',
      badgeClass: 'bg-purple-100 text-purple-900 border border-purple-300',
      mollieSubNote,
    };
  }

  return {
    key: 'nog_niet_akkoord',
    label: 'Nog niet akkoord',
    badgeClass: 'bg-amber-50 text-amber-900 border border-amber-300',
    mollieSubNote:
      rawStatus === 'Betaaltermijn verstreken' ? 'Bevestigingstermijn verstreken' : null,
  };
}

export function getBetalingStatusColor(status?: BetalingStatus | string | null): string {
  switch (status) {
    case 'Volledig betaald':
      return 'bg-emerald-100 text-emerald-800 border-emerald-300';
    case 'Voorschot betaald':
      return 'bg-green-100 text-green-800 border-green-300';
    case 'Betaling in verwerking':
      return 'bg-sky-100 text-sky-800 border-sky-300';
    case 'Bevestigd (nog niet betaald)':
      return 'bg-purple-100 text-purple-800 border-purple-300';
    case 'Algemene voorwaarden aanvaard':
      return 'bg-sky-100 text-sky-800 border-sky-300';
    case 'Terugbetaald':
    case 'Gedeeltelijk terugbetaald':
      return 'bg-purple-100 text-purple-900 border-purple-300';
    case 'Geannuleerd':
    case 'Betaling mislukt':
      return 'bg-red-100 text-red-800 border-red-300';
    case 'Betaling geannuleerd':
    case 'Betaling verlopen':
    case 'Betaaltermijn verstreken':
      return 'bg-amber-100 text-amber-900 border-amber-300';
    case 'Wacht op bevestiging':
    default:
      return 'bg-gray-100 text-gray-700 border-gray-200';
  }
}

/**
 * Berekent automatisch de uiterste betaaldatum voor het resterende bedrag:
 * - Voor de februari-reis: uiterlijk 1 maand vóór aanvang (1 januari 2027)
 * - Voor april- en overige reizen: uiterlijk 2 maanden vóór aanvang
 */
export function isFebruariExpeditie(expeditieDatum?: string | null): boolean {
  return (expeditieDatum || '').toLowerCase().includes('februari');
}

export function calculateDefaultRemainingPaymentDate(expeditieDatum?: string | null): string {
  const isFeb = isFebruariExpeditie(expeditieDatum);
  const fallback = isFeb
    ? 'Uiterlijk 1 maand voor aanvang van je expeditie'
    : 'Uiterlijk 2 maanden voor aanvang van je expeditie';

  if (!expeditieDatum) return fallback;
  const clean = expeditieDatum.replace(/\s*\(Reis\s+\d+\)$/i, '').trim().toLowerCase();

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

  // Match patronen zoals "1 - 6 februari" of "29 maart - 3 april"
  const firstPartMatch = clean.match(/^(\d{1,2})\s+([a-z]+)?\s*-\s*\d{1,2}\s+([a-z]+)/i);
  if (!firstPartMatch) {
    return fallback;
  }

  const startDay = parseInt(firstPartMatch[1], 10);
  const startMonthName = (firstPartMatch[2] || firstPartMatch[3] || '').toLowerCase();
  const startMonthIndex = monthNames.indexOf(startMonthName);
  if (startMonthIndex === -1) {
    return fallback;
  }

  const monthsBefore = isFeb ? 1 : 2;
  // Alle 2027 expedities (feb t/m sep 2027)
  const startDate = new Date(2027, startMonthIndex, startDay);
  const dueDate = new Date(startDate.getFullYear(), startDate.getMonth() - monthsBefore, startDate.getDate());

  return `${dueDate.getDate()} ${monthNames[dueDate.getMonth()]} ${dueDate.getFullYear()}`;
}

/**
 * Publieke RPC: Zoek geselecteerde deelnemer op basis van voornaam, achternaam en e-mailadres.
 */
export async function lookupDeelnemerBevestiging(
  voornaam: string,
  achternaam: string,
  email?: string
): Promise<{ data: DeelnemerBevestigingLookup | null; error: Error | null }> {
  const { data, error } = await supabase.rpc('lookup_deelnemer_bevestiging', {
    p_voornaam: voornaam.trim(),
    p_achternaam: achternaam.trim(),
    ...(email !== undefined ? { p_email: email.trim() } : {}),
  });

  if (error) {
    console.error('Error in lookupDeelnemerBevestiging:', error);
    return { data: null, error: new Error(error.message) };
  }

  return { data: data as DeelnemerBevestigingLookup, error: null };
}

/**
 * Publieke RPC: Bevestig reis (zonder betaling) of annuleer reis & inschrijving.
 */
export async function submitReisBeslissing(
  inschrijvingId: string,
  voornaam: string,
  achternaam: string,
  actie: 'bevestig' | 'annuleer',
  prijsAkkoord = false,
  voorwaardenAkkoord = false,
  versie = 'v2026.11 – Algemene Voorwaarden StepOut! Expedition BV',
  email?: string
): Promise<{ data: DeelnemerBevestigingLookup | null; error: Error | null }> {
  const { data, error } = await supabase.rpc('submit_reis_beslissing', {
    p_inschrijving_id: inschrijvingId,
    p_voornaam: voornaam.trim(),
    p_achternaam: achternaam.trim(),
    p_actie: actie,
    p_prijs_akkoord: prijsAkkoord,
    p_voorwaarden_akkoord: voorwaardenAkkoord,
    p_versie: versie,
    ...(email ? { p_email: email.trim().toLowerCase() } : {}),
  });

  if (error) {
    console.error('Error in submitReisBeslissing:', error);
    return { data: null, error: new Error(error.message) };
  }

  return { data: data as DeelnemerBevestigingLookup, error: null };
}

/**
 * Publieke RPC: Sla het akkoord met de algemene voorwaarden op de bevestigingspagina onmiddellijk op.
 */
export async function acceptBevestigingVoorwaarden(
  inschrijvingId: string,
  voornaam: string,
  achternaam: string,
  versie = 'v2026.11 (StepOut! Expedition BV)'
): Promise<{ success: boolean; accepted_at?: string; error: Error | null }> {
  const { data, error } = await supabase.rpc('accept_bevestiging_voorwaarden', {
    p_inschrijving_id: inschrijvingId,
    p_voornaam: voornaam.trim(),
    p_achternaam: achternaam.trim(),
    p_versie: versie,
  });

  if (error) {
    console.error('Error in acceptBevestigingVoorwaarden:', error);
    return { success: false, error: new Error(error.message) };
  }

  return {
    success: true,
    accepted_at: (data as { accepted_at?: string })?.accepted_at,
    error: null,
  };
}

/**
 * Admin: Haal bevestigingsdeadlines per expeditie op uit reis_begeleiders.
 */
export async function getAllReisDeadlines(): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from('reis_begeleiders')
    .select('week, uiterste_bevestigingsdatum');

  if (error || !data) {
    console.warn('Error fetching reis deadlines:', error);
    return {};
  }

  const map: Record<string, string> = {};
  for (const row of data as Array<{ week: string; uiterste_bevestigingsdatum?: string | null }>) {
    if (row.uiterste_bevestigingsdatum) {
      map[row.week] = row.uiterste_bevestigingsdatum;
    }
  }
  return map;
}

/**
 * Admin: Haal betaaldeadlines (klokje 2) per expeditie op uit reis_begeleiders.
 */
export async function getAllReisPaymentDeadlines(): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from('reis_begeleiders')
    .select('week, uiterste_betaaldatum');

  if (error || !data) {
    console.warn('Error fetching reis payment deadlines:', error);
    return {};
  }

  const map: Record<string, string> = {};
  for (const row of data as Array<{ week: string; uiterste_betaaldatum?: string | null }>) {
    if (row.uiterste_betaaldatum) {
      map[row.week] = row.uiterste_betaaldatum;
    }
  }
  return map;
}

/**
 * Admin: Sla de uiterste bevestigingsdatum op voor een volledige expeditie.
 */
export async function saveReisDeadline(
  week: string,
  uiterste_bevestigingsdatum: string
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await supabase
    .from('reis_begeleiders')
    .upsert(
      {
        week,
        uiterste_bevestigingsdatum,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'week' }
    );

  if (error) {
    console.error('Error saving reis deadline:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Admin: Sla de uiterste betaaldatum (klokje 2) op voor een volledige expeditie.
 */
export async function saveReisPaymentDeadline(
  week: string,
  uiterste_betaaldatum: string
): Promise<{ success: boolean; error: Error | null }> {
  const { error } = await supabase
    .from('reis_begeleiders')
    .upsert(
      {
        week,
        uiterste_betaaldatum,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'week' }
    );

  if (error) {
    console.error('Error saving reis payment deadline:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Admin: Werk betalings- en bevestigingsvelden bij voor een deelnemer (alle rijen van die persoon).
 */
export async function updateDeelnemerBetalingAdmin(
  ids: string[],
  updates: Partial<{
    betaling_status: BetalingStatus;
    totaal_bedrag: number;
    betaald_bedrag: number;
    betaaldatum: string | null;
    mollie_transactienummer: string | null;
    uiterste_bevestigingsdatum: string | null;
    uiterste_betaaldatum: string | null;
    uiterste_resterende_betaaldatum: string | null;
    bevestiging_voorwaarden_akkoord: boolean;
    bevestiging_voorwaarden_datum: string | null;
    toegewezen_reis: string | null;
    wachtrij_reis: string | null;
    reis_bevestigd: boolean;
    geannuleerd: boolean;
    geannuleerd_datum: string | null;
  }>
): Promise<{ success: boolean; error: Error | null }> {
  if (ids.length === 0) return { success: true, error: null };

  const { error } = await supabase
    .from(TABLE_NAME)
    .update(updates)
    .in('id', ids);

  if (error) {
    console.error('Error updating deelnemer betaling admin:', error);
    return { success: false, error: new Error(error.message) };
  }

  return { success: true, error: null };
}

/**
 * Admin: Zet een deelnemer (alle rijen van die persoon) op Geannuleerd of herstel deze weer.
 */
export async function setDeelnemerGeannuleerd(
  ids: string[],
  geannuleerd: boolean,
  hasPaidAmount = false
): Promise<{ success: boolean; error: Error | null }> {
  if (ids.length === 0) return { success: true, error: null };

  const updates = geannuleerd
    ? {
        geannuleerd: true,
        geannuleerd_datum: new Date().toISOString(),
        reis_bevestigd: false,
        betaling_status: 'Geannuleerd' as BetalingStatus,
        wachtrij_reis: null,
      }
    : {
        geannuleerd: false,
        geannuleerd_datum: null,
        ...(!hasPaidAmount ? { betaling_status: 'Wacht op bevestiging' as BetalingStatus } : {}),
      };

  return updateDeelnemerBetalingAdmin(ids, updates);
}

