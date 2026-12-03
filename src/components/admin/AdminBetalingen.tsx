import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  BetalingStatus,
  BetalingTransaction,
  Inschrijving,
  MollieMode,
} from '@/types/inschrijving';
import {
  BETALING_STATUSSEN,
  getBetalingStatusColor,
  getAllReisDeadlines,
  getAllReisPaymentDeadlines,
  saveReisDeadline,
  saveReisPaymentDeadline,
  setDeelnemerGeannuleerd,
  updateDeelnemerBetalingAdmin,
  calculateDefaultRemainingPaymentDate,
  isFebruariExpeditie,
} from '@/services/inschrijvingenService';
import { isInschrijvingGeannuleerd } from './AdminGeannuleerd';
import {
  adminSyncAllMolliePayments,
  adminSyncSingleMolliePayment,
  getActiveMollieMode,
  getAllBetalingen,
  getMollieTxStatusBadgeClass,
  getMollieTxStatusLabel,
} from '@/services/mollieService';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  CreditCard,
  Euro,
  Eye,
  FlaskConical,
  Loader2,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Undo2,
  Users,
  UserX,
  AlertTriangle,
  Receipt,
} from 'lucide-react';
import { format } from 'date-fns';
import { nl } from 'date-fns/locale';

interface AdminBetalingenProps {
  inschrijvingen: Inschrijving[];
  onOpenDetail: (inschrijving: Inschrijving) => void;
  onRefresh: () => void;
}

const DEFAULT_DEADLINE_ISO = '2026-12-03T21:00';
const DEFAULT_PAYMENT_DEADLINE_ISO = '2026-12-05T20:00';

const CHRONOLOGICAL_WEEKS = [
  '31 januari - 5 februari',
  '1 - 6 februari',
  '28 maart - 2 april',
  '29 maart - 3 april',
  '5 - 10 april',
  '2 - 7 mei',
  '20 - 25 juni',
  '27 juni - 2 juli',
  '4 - 9 juli',
  '11 - 16 juli',
  '18 - 23 juli',
  '25 - 30 juli',
  '1 - 6 augustus',
  '8 - 13 augustus',
  '15 - 20 augustus',
  '22 - 27 augustus',
  '29 augustus - 3 september',
  '5 - 10 september',
  '12 - 17 september',
  '19 - 24 september',
];

function getBaseWeek(reisKey: string): string {
  return reisKey.replace(/\s*\(Reis\s+\d+\)$/i, '').trim();
}

function getTripNumber(reisKey: string): number {
  const match = reisKey.match(/\(Reis\s+(\d+)\)$/i);
  return match ? parseInt(match[1], 10) : 1;
}

function normalizePersonName(naam?: string | null): string {
  return (naam || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function toDatetimeLocalValue(
  isoString?: string | null,
  fallback = DEFAULT_DEADLINE_ISO
): string {
  if (!isoString) return fallback;
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return fallback;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function addHoursFromNowLocal(hours: number): string {
  const target = new Date(Date.now() + hours * 60 * 60 * 1000);
  target.setSeconds(0, 0);
  return toDatetimeLocalValue(target.toISOString());
}

function formatRemainingBadge(localDatetime: string): { text: string; expired: boolean } {
  const target = new Date(localDatetime);
  if (isNaN(target.getTime())) return { text: 'Niet ingesteld', expired: false };
  const diffMs = target.getTime() - Date.now();
  if (diffMs <= 0) return { text: 'Verstreken', expired: true };
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return { text: `Nog ${days}d ${hours}u`, expired: false };
  return { text: `Nog ${hours}u ${mins}m`, expired: false };
}

function formatEuro(amount: number): string {
  const fixed = Number(amount || 0).toFixed(2);
  return `€${fixed.endsWith('.00') ? fixed.slice(0, -3) : fixed.replace('.', ',')}`;
}

interface SelectedPersonGroup {
  primary: Inschrijving;
  allIds: string[];
  toegewezenReis: string;
}

export function AdminBetalingen({
  inschrijvingen,
  onOpenDetail,
  onRefresh,
}: AdminBetalingenProps) {
  // Gescheiden weergave tussen echte (live) betalingen en testbetalingen
  const [viewMode, setViewMode] = useState<MollieMode>('live');
  const [serverMollieMode, setServerMollieMode] = useState<MollieMode | null>(null);
  const [mollieConfigured, setMollieConfigured] = useState<boolean>(true);

  const [betalingen, setBetalingen] = useState<BetalingTransaction[]>([]);
  const [isLoadingTx, setIsLoadingTx] = useState(false);
  const [isSyncingAll, setIsSyncingAll] = useState(false);
  const [syncingTxId, setSyncingTxId] = useState<string | null>(null);
  const [syncSuccessMsg, setSyncSuccessMsg] = useState<string | null>(null);
  const [expandedTxPersonIds, setExpandedTxPersonIds] = useState<Record<string, boolean>>({});

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [reisDeadlines, setReisDeadlines] = useState<Record<string, string>>({});
  const [deadlineDrafts, setDeadlineDrafts] = useState<Record<string, string>>({});
  const [savingDeadlineTrip, setSavingDeadlineTrip] = useState<string | null>(null);
  const [savedDeadlineTrip, setSavedDeadlineTrip] = useState<string | null>(null);

  const [reisPaymentDeadlines, setReisPaymentDeadlines] = useState<Record<string, string>>({});
  const [paymentDeadlineDrafts, setPaymentDeadlineDrafts] = useState<Record<string, string>>({});
  const [savingPaymentDeadlineTrip, setSavingPaymentDeadlineTrip] = useState<string | null>(null);
  const [savedPaymentDeadlineTrip, setSavedPaymentDeadlineTrip] = useState<string | null>(null);

  const [savingPersonId, setSavingPersonId] = useState<string | null>(null);
  const [savedPersonId, setSavedPersonId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Bewerkbare velden per deelnemer (inclusief individuele bevestigings- en betaalklokjes)
  const [personDrafts, setPersonDrafts] = useState<
    Record<
      string,
      {
        betaling_status: BetalingStatus;
        totaal_bedrag: string;
        betaald_bedrag: string;
        betaaldatum: string;
        mollie_transactienummer: string;
        uiterste_bevestigingsdatum: string;
        uiterste_betaaldatum: string;
        uiterste_resterende_betaaldatum: string;
      }
    >
  >({});

  const loadTransactionsAndMode = useCallback(async () => {
    setIsLoadingTx(true);
    const [txRes, modeRes] = await Promise.all([getAllBetalingen(), getActiveMollieMode()]);
    setBetalingen(txRes.data);
    setServerMollieMode(modeRes.activeMode);
    setMollieConfigured(modeRes.configured);
    // Als de server momenteel in testmodus draait en er zijn al testtransacties (maar nog geen live),
    // toon meteen het tabblad dat past bij de actieve servermodus.
    if (modeRes.activeMode === 'test') {
      const hasLivePaid = txRes.data.some((t) => t.mollie_mode === 'live' && t.status === 'paid');
      if (!hasLivePaid) {
        setViewMode('test');
      }
    }
    setIsLoadingTx(false);
  }, []);

  useEffect(() => {
    loadTransactionsAndMode();
    getAllReisDeadlines().then((data) => {
      setReisDeadlines(data);
      const localMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(data)) {
        localMap[k] = toDatetimeLocalValue(v, DEFAULT_DEADLINE_ISO);
      }
      setDeadlineDrafts(localMap);
    });
    getAllReisPaymentDeadlines().then((data) => {
      setReisPaymentDeadlines(data);
      const localMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(data)) {
        localMap[k] = toDatetimeLocalValue(v, DEFAULT_PAYMENT_DEADLINE_ISO);
      }
      setPaymentDeadlineDrafts(localMap);
    });
  }, [loadTransactionsAndMode]);

  const modeBetalingen = useMemo(
    () => betalingen.filter((t) => t.mollie_mode === viewMode),
    [betalingen, viewMode]
  );

  const testTxCount = useMemo(
    () => betalingen.filter((t) => t.mollie_mode === 'test').length,
    [betalingen]
  );

  const liveTxCount = useMemo(
    () => betalingen.filter((t) => t.mollie_mode === 'live').length,
    [betalingen]
  );

  // Groepeer alle actieve geselecteerde deelnemers per unieke persoon (geannuleerden staan op het tabblad Geannuleerd)
  const selectedParticipants = useMemo<SelectedPersonGroup[]>(() => {
    const map = new Map<string, SelectedPersonGroup>();

    for (const item of inschrijvingen) {
      if (!item.toegewezen_reis || !item.toegewezen_reis.trim()) continue;
      if (isInschrijvingGeannuleerd(item)) continue;
      const normName = normalizePersonName(item.naam);
      const key = normName || item.id;
      const existing = map.get(key);

      if (!existing) {
        map.set(key, {
          primary: item,
          allIds: [item.id],
          toegewezenReis: item.toegewezen_reis.trim(),
        });
      } else {
        if (!existing.allIds.includes(item.id)) {
          existing.allIds.push(item.id);
        }
        if (!existing.primary.email && item.email) {
          existing.primary = {
            ...item,
            toegewezen_reis: existing.toegewezenReis,
            betaling_status: existing.primary.betaling_status || item.betaling_status,
            totaal_bedrag: existing.primary.totaal_bedrag ?? item.totaal_bedrag,
            betaald_bedrag: existing.primary.betaald_bedrag ?? item.betaald_bedrag,
            test_betaling_status:
              existing.primary.test_betaling_status || item.test_betaling_status,
            test_betaald_bedrag:
              existing.primary.test_betaald_bedrag ?? item.test_betaald_bedrag,
            bevestiging_voorwaarden_akkoord:
              existing.primary.bevestiging_voorwaarden_akkoord ||
              item.bevestiging_voorwaarden_akkoord,
            bevestiging_voorwaarden_datum:
              existing.primary.bevestiging_voorwaarden_datum ||
              item.bevestiging_voorwaarden_datum,
          };
        }
      }
    }

    return Array.from(map.values());
  }, [inschrijvingen]);

  // Koppel transacties uit `betalingen` (gefilterd op live/test) aan elke deelnemer
  const getTransactionsForPerson = useCallback(
    (p: SelectedPersonGroup): BetalingTransaction[] => {
      const idSet = new Set(p.allIds);
      const normName = normalizePersonName(p.primary.naam);
      return modeBetalingen.filter(
        (tx) =>
          tx.toegewezen_reis === p.toegewezenReis &&
          (idSet.has(tx.inschrijving_id) ||
            normalizePersonName(tx.deelnemer_naam) === normName)
      );
    },
    [modeBetalingen]
  );

  // Haal de effectieve betaalvelden op voor live of test
  const getModePaymentFields = useCallback(
    (item: Inschrijving) => {
      const totaal = Number(item.totaal_bedrag ?? 450);
      if (viewMode === 'test') {
        const betaald = Number(item.test_betaald_bedrag ?? 0);
        const status = (item.test_betaling_status ||
          (item.reis_bevestigd
            ? 'Bevestigd (nog niet betaald)'
            : item.geannuleerd
              ? 'Geannuleerd'
              : 'Wacht op bevestiging')) as BetalingStatus;
        return {
          totaal,
          betaald,
          openstaand: Math.max(totaal - betaald, 0),
          status,
          betaaldatum: item.test_betaaldatum || null,
          mollieId: item.test_mollie_transactienummer || null,
        };
      }

      const betaald = Number(item.betaald_bedrag ?? 0);
      const status = (item.betaling_status || 'Wacht op bevestiging') as BetalingStatus;
      return {
        totaal,
        betaald,
        openstaand: Math.max(totaal - betaald, 0),
        status,
        betaaldatum: item.betaaldatum || null,
        mollieId: item.mollie_transactienummer || null,
      };
    },
    [viewMode]
  );

  // Groepeer per expeditie in chronologische volgorde
  const expeditionGroups = useMemo(() => {
    const groupsMap = new Map<string, SelectedPersonGroup[]>();
    for (const p of selectedParticipants) {
      const list = groupsMap.get(p.toegewezenReis) || [];
      list.push(p);
      groupsMap.set(p.toegewezenReis, list);
    }

    const keys = Array.from(groupsMap.keys()).sort((a, b) => {
      const baseA = getBaseWeek(a);
      const baseB = getBaseWeek(b);
      const idxA = CHRONOLOGICAL_WEEKS.indexOf(baseA);
      const idxB = CHRONOLOGICAL_WEEKS.indexOf(baseB);
      if (idxA !== idxB) {
        if (idxA === -1) return 1;
        if (idxB === -1) return -1;
        return idxA - idxB;
      }
      return getTripNumber(a) - getTripNumber(b);
    });

    return keys.map((tripKey) => {
      const members = (groupsMap.get(tripKey) || []).sort((a, b) =>
        (a.primary.naam || '').localeCompare(b.primary.naam || '')
      );

      let totalDue = 0;
      let totalReceived = 0;
      let confirmedCount = 0;
      let tripConfirmedCount = 0;

      for (const m of members) {
        const fields = getModePaymentFields(m.primary);
        totalDue += fields.totaal;
        totalReceived += fields.betaald;
        if (m.primary.reis_bevestigd || fields.betaald > 0) {
          tripConfirmedCount += 1;
        }
        if (
          fields.status === 'Voorschot betaald' ||
          fields.status === 'Volledig betaald' ||
          fields.betaald >= 250
        ) {
          confirmedCount += 1;
        }
      }

      return {
        tripKey,
        members,
        totalDue,
        totalReceived,
        totalOutstanding: Math.max(totalDue - totalReceived, 0),
        confirmedCount,
        tripConfirmedCount,
      };
    });
  }, [selectedParticipants, getModePaymentFields]);

  const globalTotals = useMemo(() => {
    let totalDue = 0;
    let totalReceived = 0;
    let confirmedCount = 0;
    let termsAcceptedCount = 0;

    for (const g of expeditionGroups) {
      totalDue += g.totalDue;
      totalReceived += g.totalReceived;
      confirmedCount += g.confirmedCount;
      for (const m of g.members) {
        if (m.primary.bevestiging_voorwaarden_akkoord) {
          termsAcceptedCount += 1;
        }
      }
    }

    return {
      totalParticipants: selectedParticipants.length,
      totalDue,
      totalReceived,
      totalOutstanding: Math.max(totalDue - totalReceived, 0),
      confirmedCount,
      termsAcceptedCount,
    };
  }, [expeditionGroups, selectedParticipants.length]);

  const getDraftForPerson = (p: SelectedPersonGroup) => {
    const draftKey = `${viewMode}:${p.primary.id}`;
    const existing = personDrafts[draftKey];
    if (existing) return existing;

    const fields = getModePaymentFields(p.primary);
    const tripDeadlineIso =
      reisDeadlines[p.toegewezenReis] ||
      reisDeadlines[getBaseWeek(p.toegewezenReis)] ||
      '2026-12-03T21:00:00+01:00';
    const tripPaymentDeadlineIso =
      reisPaymentDeadlines[p.toegewezenReis] ||
      reisPaymentDeadlines[getBaseWeek(p.toegewezenReis)] ||
      '2026-12-05T20:00:00+01:00';

    return {
      betaling_status: fields.status,
      totaal_bedrag: String(fields.totaal),
      betaald_bedrag: String(fields.betaald),
      betaaldatum: fields.betaaldatum ? toDatetimeLocalValue(fields.betaaldatum) : '',
      mollie_transactienummer: fields.mollieId || '',
      uiterste_bevestigingsdatum: toDatetimeLocalValue(
        p.primary.uiterste_bevestigingsdatum || tripDeadlineIso,
        DEFAULT_DEADLINE_ISO
      ),
      uiterste_betaaldatum: toDatetimeLocalValue(
        p.primary.uiterste_betaaldatum || tripPaymentDeadlineIso,
        DEFAULT_PAYMENT_DEADLINE_ISO
      ),
      uiterste_resterende_betaaldatum:
        p.primary.uiterste_resterende_betaaldatum ||
        calculateDefaultRemainingPaymentDate(p.toegewezenReis),
    };
  };

  const updatePersonDraft = (
    p: SelectedPersonGroup,
    patch: Partial<ReturnType<typeof getDraftForPerson>>
  ) => {
    const draftKey = `${viewMode}:${p.primary.id}`;
    const current = getDraftForPerson(p);
    setPersonDrafts((prev) => ({
      ...prev,
      [draftKey]: { ...current, ...patch },
    }));
  };

  const handleSyncAllMollie = async () => {
    setIsSyncingAll(true);
    setErrorMsg(null);
    setSyncSuccessMsg(null);

    const { synced, activeMode, error } = await adminSyncAllMolliePayments();
    setIsSyncingAll(false);

    if (error) {
      setErrorMsg(error.message);
      return;
    }

    setSyncSuccessMsg(
      `${synced} transactie${synced === 1 ? '' : 's'} gesynchroniseerd met de Mollie API (${activeMode === 'test' ? 'Testmodus' : 'Livemodus'}).`
    );
    setTimeout(() => setSyncSuccessMsg(null), 5000);
    await loadTransactionsAndMode();
    onRefresh();
  };

  const handleSyncSingleTx = async (molliePaymentId: string) => {
    setSyncingTxId(molliePaymentId);
    setErrorMsg(null);
    const { success, error } = await adminSyncSingleMolliePayment(molliePaymentId);
    setSyncingTxId(null);

    if (!success) {
      setErrorMsg(error?.message || 'Kon transactie niet synchroniseren met Mollie.');
      return;
    }

    await loadTransactionsAndMode();
    onRefresh();
  };

  const handleSaveTripDeadline = async (tripKey: string) => {
    const localVal = deadlineDrafts[tripKey] || DEFAULT_DEADLINE_ISO;
    const isoVal = new Date(localVal).toISOString();

    setSavingDeadlineTrip(tripKey);
    setErrorMsg(null);
    const { success, error } = await saveReisDeadline(tripKey, isoVal);
    setSavingDeadlineTrip(null);

    if (!success) {
      setErrorMsg(error?.message || 'Kon expeditie-deadline niet opslaan.');
      return;
    }

    setReisDeadlines((prev) => ({ ...prev, [tripKey]: isoVal }));
    setSavedDeadlineTrip(tripKey);
    setTimeout(() => {
      setSavedDeadlineTrip((prev) => (prev === tripKey ? null : prev));
    }, 2000);
  };

  const handleSaveTripPaymentDeadline = async (tripKey: string) => {
    const localVal = paymentDeadlineDrafts[tripKey] || DEFAULT_PAYMENT_DEADLINE_ISO;
    const isoVal = new Date(localVal).toISOString();

    setSavingPaymentDeadlineTrip(tripKey);
    setErrorMsg(null);
    const { success, error } = await saveReisPaymentDeadline(tripKey, isoVal);
    setSavingPaymentDeadlineTrip(null);

    if (!success) {
      setErrorMsg(error?.message || 'Kon betaaldeadline voor expeditie niet opslaan.');
      return;
    }

    setReisPaymentDeadlines((prev) => ({ ...prev, [tripKey]: isoVal }));
    setSavedPaymentDeadlineTrip(tripKey);
    setTimeout(() => {
      setSavedPaymentDeadlineTrip((prev) => (prev === tripKey ? null : prev));
    }, 2000);
  };

  const handleSavePersonPayment = async (p: SelectedPersonGroup) => {
    const draft = getDraftForPerson(p);
    const totaal = parseFloat(draft.totaal_bedrag) || 450;
    const betaald = parseFloat(draft.betaald_bedrag) || 0;
    const betaaldatum = draft.betaaldatum ? new Date(draft.betaaldatum).toISOString() : null;
    const uitersteBevestiging = draft.uiterste_bevestigingsdatum
      ? new Date(draft.uiterste_bevestigingsdatum).toISOString()
      : null;
    const uitersteBetaling = draft.uiterste_betaaldatum
      ? new Date(draft.uiterste_betaaldatum).toISOString()
      : null;

    // Als de bevestigingsdeadline in de toekomst wordt gezet voor iemand met 'Betaaltermijn verstreken', ontgrendel dan direct
    const effectiveStatus: BetalingStatus =
      draft.betaling_status === 'Betaaltermijn verstreken' &&
      uitersteBevestiging &&
      new Date(uitersteBevestiging).getTime() > Date.now()
        ? 'Wacht op bevestiging'
        : draft.betaling_status;

    setSavingPersonId(p.primary.id);
    setErrorMsg(null);

    const payload =
      viewMode === 'test'
        ? {
            totaal_bedrag: totaal,
            uiterste_bevestigingsdatum: uitersteBevestiging,
            uiterste_betaaldatum: uitersteBetaling,
            uiterste_resterende_betaaldatum: draft.uiterste_resterende_betaaldatum.trim() || null,
          }
        : {
            betaling_status: effectiveStatus,
            totaal_bedrag: totaal,
            betaald_bedrag: betaald,
            betaaldatum,
            mollie_transactienummer: draft.mollie_transactienummer.trim() || null,
            uiterste_bevestigingsdatum: uitersteBevestiging,
            uiterste_betaaldatum: uitersteBetaling,
            uiterste_resterende_betaaldatum: draft.uiterste_resterende_betaaldatum.trim() || null,
          };

    const { success, error } = await updateDeelnemerBetalingAdmin(p.allIds, payload);
    setSavingPersonId(null);

    if (!success) {
      setErrorMsg(error?.message || 'Kon betalingsgegevens niet opslaan.');
      return;
    }

    setSavedPersonId(p.primary.id);
    setTimeout(() => {
      setSavedPersonId((prev) => (prev === p.primary.id ? null : prev));
    }, 2000);
    onRefresh();
  };

  const handleMarkCancelled = async (p: SelectedPersonGroup) => {
    const confirmed = window.confirm(
      `Weet je zeker dat je ${p.primary.naam} wilt verplaatsen naar de lijst Geannuleerd?`
    );
    if (!confirmed) return;

    setSavingPersonId(p.primary.id);
    setErrorMsg(null);

    const { success, error } = await setDeelnemerGeannuleerd(p.allIds, true);
    setSavingPersonId(null);

    if (!success) {
      setErrorMsg(error?.message || 'Kon deelnemer niet op Geannuleerd zetten.');
      return;
    }

    onRefresh();
  };

  const handleReleaseSpot = async (p: SelectedPersonGroup) => {
    const confirmed = window.confirm(
      `Weet je zeker dat je de plaats van ${p.primary.naam} in ${p.toegewezenReis} opnieuw wilt vrijgeven?`
    );
    if (!confirmed) return;

    setSavingPersonId(p.primary.id);
    setErrorMsg(null);

    const { success, error } = await updateDeelnemerBetalingAdmin(p.allIds, {
      toegewezen_reis: null,
      betaling_status: 'Wacht op bevestiging',
    });

    setSavingPersonId(null);

    if (!success) {
      setErrorMsg(error?.message || 'Kon plaats niet vrijgeven.');
      return;
    }

    onRefresh();
  };

  return (
    <div className="h-[calc(100vh-64px)] overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Top Samenvatting, Modus-switch (Live vs Test) & Globale Financiële Kaarten */}
        <div className="bg-white rounded-3xl p-5 sm:p-6 shadow-soft border border-gray-100 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl sm:text-3xl font-display font-bold text-charcoal flex items-center gap-2.5">
                  <CreditCard className="w-7 h-7 text-[#1F4E37]" />
                  Mollie Betalingen &amp; Bevestigingen
                </h1>

                {serverMollieMode === 'test' && (
                  <Badge className="bg-amber-100 text-amber-900 border-amber-300 text-xs font-bold">
                    <FlaskConical className="w-3.5 h-3.5 mr-1" />
                    Server staat op Mollie TEST-key
                  </Badge>
                )}
                {serverMollieMode === 'live' && (
                  <Badge className="bg-emerald-100 text-emerald-900 border-emerald-300 text-xs font-bold">
                    <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                    Server staat op Mollie LIVE-key
                  </Badge>
                )}
                {!mollieConfigured && (
                  <Badge className="bg-red-100 text-red-800 border-red-300 text-xs font-bold">
                    <AlertTriangle className="w-3.5 h-3.5 mr-1" />
                    MOLLIE_API_KEY ontbreekt nog in Supabase Secrets
                  </Badge>
                )}
              </div>
              <p className="text-sm text-gray-soft">
                Automatisch bijgewerkt via beveiligde Mollie webhooks. Testbetalingen en echte betalingen blijven strikt gescheiden.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {/* Live vs Test weergave-toggle */}
              <div className="inline-flex bg-gray-100 rounded-2xl p-1 border border-gray-200">
                <button
                  type="button"
                  onClick={() => setViewMode('live')}
                  className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 ${
                    viewMode === 'live'
                      ? 'bg-[#1F4E37] text-white shadow-sm'
                      : 'text-charcoal/70 hover:text-charcoal'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Live betalingen ({liveTxCount})
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('test')}
                  className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 ${
                    viewMode === 'test'
                      ? 'bg-amber-500 text-white shadow-sm'
                      : 'text-charcoal/70 hover:text-charcoal'
                  }`}
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  Testbetalingen ({testTxCount})
                </button>
              </div>

              {/* Synchroniseer met Mollie API knop */}
              <Button
                type="button"
                size="sm"
                disabled={isSyncingAll || !mollieConfigured}
                onClick={handleSyncAllMollie}
                className="h-10 px-4 bg-purple-accent hover:bg-purple-accent/90 text-white rounded-xl font-semibold text-xs sm:text-sm"
              >
                {isSyncingAll ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                    Synchroniseren...
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4 mr-1.5" />
                    Sync met Mollie API
                  </>
                )}
              </Button>
            </div>
          </div>

          {viewMode === 'test' && (
            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs sm:text-sm flex items-center gap-2.5">
              <FlaskConical className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Je bekijkt nu <strong>Testbetalingen</strong>. Deze bedragen hebben geen enkele invloed op de echte financiële cijfers onder <em>Live betalingen</em>.
              </span>
            </div>
          )}

          {syncSuccessMsg && (
            <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{syncSuccessMsg}</span>
            </div>
          )}

          {/* Globale Financiële Kaarten */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="px-4 py-3 rounded-2xl bg-mint/45 border border-[#1F4E37]/20">
              <p className="text-[11px] uppercase tracking-wider text-[#1F4E37] font-semibold">
                {viewMode === 'test' ? 'Test ontvangen' : 'Totaal ontvangen'}
              </p>
              <p className="text-xl font-display font-bold text-[#1F4E37]">
                {formatEuro(globalTotals.totalReceived)}
              </p>
            </div>

            <div className="px-4 py-3 rounded-2xl bg-amber-50 border border-amber-200">
              <p className="text-[11px] uppercase tracking-wider text-amber-800 font-semibold">
                Openstaand bedrag
              </p>
              <p className="text-xl font-display font-bold text-amber-900">
                {formatEuro(globalTotals.totalOutstanding)}
              </p>
            </div>

            <div className="px-4 py-3 rounded-2xl bg-emerald-50 border border-emerald-200">
              <p className="text-[11px] uppercase tracking-wider text-emerald-800 font-semibold">
                Betaald ({viewMode === 'test' ? 'test' : 'live'})
              </p>
              <p className="text-xl font-display font-bold text-emerald-900">
                {globalTotals.confirmedCount} / {globalTotals.totalParticipants}
              </p>
            </div>

            <div className="px-4 py-3 rounded-2xl bg-lavender/45 border border-purple-accent/20">
              <p className="text-[11px] uppercase tracking-wider text-purple-accent font-semibold">
                Voorwaarden akkoord
              </p>
              <p className="text-xl font-display font-bold text-charcoal">
                {globalTotals.termsAcceptedCount} / {globalTotals.totalParticipants}
              </p>
            </div>
          </div>

          {/* Filter- en zoekbalk */}
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 pt-4 border-t border-gray-100">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                  statusFilter === 'all'
                    ? 'bg-charcoal text-white'
                    : 'bg-gray-100 text-charcoal/70 hover:bg-gray-200'
                }`}
              >
                Alle ({selectedParticipants.length})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('paid')}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                  statusFilter === 'paid'
                    ? 'bg-emerald-700 text-white'
                    : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                }`}
              >
                Betaald ({globalTotals.confirmedCount})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('unpaid')}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                  statusFilter === 'unpaid'
                    ? 'bg-amber-600 text-white'
                    : 'bg-amber-50 text-amber-900 hover:bg-amber-100'
                }`}
              >
                Nog niet betaald ({globalTotals.totalParticipants - globalTotals.confirmedCount})
              </button>
              {[
                'Voorschot betaald',
                'Volledig betaald',
                'Betaling in verwerking',
                'Betaling mislukt',
                'Betaling geannuleerd',
                'Betaling verlopen',
                'Terugbetaald',
              ].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1.5 rounded-xl text-xs font-medium transition-all ${
                    statusFilter === st
                      ? 'bg-purple-accent text-white'
                      : 'bg-gray-100 text-charcoal/70 hover:bg-gray-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <div className="relative w-full md:w-72">
              <Search className="w-4 h-4 text-gray-soft absolute left-3.5 top-1/2 -translate-y-1/2" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Zoek naam, expeditie of tr_..."
                className="pl-9 bg-gray-50 border-gray-200 rounded-xl"
              />
            </div>
          </div>

          {errorMsg && (
            <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Overzicht per expeditie */}
        <div className="space-y-6">
          {expeditionGroups.map((group) => {
            const isFeb = isFebruariExpeditie(group.tripKey);
            const defaultRestDeadline = calculateDefaultRemainingPaymentDate(group.tripKey);

            const filteredMembers = group.members.filter((m) => {
              const fields = getModePaymentFields(m.primary);
              const isPaid =
                fields.status === 'Voorschot betaald' ||
                fields.status === 'Volledig betaald' ||
                fields.betaald >= 250;

              if (statusFilter === 'paid' && !isPaid) return false;
              if (statusFilter === 'unpaid' && isPaid) return false;
              if (statusFilter === 'Bevestigd (nog niet betaald)') {
                const isTripConfirmedUnpaid =
                  Boolean(m.primary.reis_bevestigd) && !isPaid && !m.primary.geannuleerd;
                if (!isTripConfirmedUnpaid && fields.status !== statusFilter) return false;
              } else if (
                statusFilter !== 'all' &&
                statusFilter !== 'paid' &&
                statusFilter !== 'unpaid' &&
                fields.status !== statusFilter
              ) {
                return false;
              }

              if (searchQuery.trim()) {
                const q = searchQuery.trim().toLowerCase();
                const personTxs = getTransactionsForPerson(m);
                const matchNaam = (m.primary.naam || '').toLowerCase().includes(q);
                const matchReis = group.tripKey.toLowerCase().includes(q);
                const matchMollie =
                  (fields.mollieId || '').toLowerCase().includes(q) ||
                  personTxs.some((tx) =>
                    (tx.mollie_payment_id || '').toLowerCase().includes(q)
                  );
                if (!matchNaam && !matchReis && !matchMollie) return false;
              }

              return true;
            });

            if (filteredMembers.length === 0 && (searchQuery.trim() || statusFilter !== 'all')) {
              return null;
            }

            const tripDeadlineValue =
              deadlineDrafts[group.tripKey] ||
              toDatetimeLocalValue(
                reisDeadlines[group.tripKey] ||
                  reisDeadlines[getBaseWeek(group.tripKey)] ||
                  '2026-12-03T21:00:00+01:00',
                DEFAULT_DEADLINE_ISO
              );
            const tripPaymentDeadlineValue =
              paymentDeadlineDrafts[group.tripKey] ||
              toDatetimeLocalValue(
                reisPaymentDeadlines[group.tripKey] ||
                  reisPaymentDeadlines[getBaseWeek(group.tripKey)] ||
                  '2026-12-05T20:00:00+01:00',
                DEFAULT_PAYMENT_DEADLINE_ISO
              );

            return (
              <div
                key={group.tripKey}
                className="bg-white rounded-3xl shadow-soft border border-gray-100 overflow-hidden"
              >
                {/* Expeditie Header + Financieel Overzicht + Betaaldeadline 2e helft */}
                <div className="px-5 sm:px-7 py-5 bg-gradient-to-r from-white via-mint/20 to-lavender/20 border-b border-gray-100 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="w-9 h-9 rounded-xl bg-[#1F4E37] text-mint flex items-center justify-center shrink-0">
                        <Calendar className="w-4 h-4" />
                      </span>
                      <h2 className="text-lg sm:text-xl font-display font-bold text-charcoal">
                        Expeditie: {group.tripKey}
                      </h2>
                      <Badge className="bg-emerald-100 text-emerald-900 border-emerald-300 text-xs font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                        {group.tripConfirmedCount} / {group.members.length} bevestigd
                      </Badge>
                      <Badge className="bg-[#1F4E37] text-mint border-[#1F4E37] text-xs font-semibold">
                        <Users className="w-3.5 h-3.5 mr-1" />
                        {group.confirmedCount} / {group.members.length} betaald
                      </Badge>
                      <Badge className="bg-purple-accent/10 text-purple-accent border-purple-accent/20 text-xs font-semibold">
                        <Clock className="w-3.5 h-3.5 mr-1" />
                        Deadline 2e helft: {defaultRestDeadline} ({isFeb ? '1m' : '2m'} voor vertrek)
                      </Badge>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-2">
                      <Euro className="w-4 h-4 text-emerald-700" />
                      <div>
                        <span className="text-[10px] uppercase tracking-wider text-emerald-800 block font-semibold">
                          Ontvangen
                        </span>
                        <span className="text-sm font-display font-bold text-emerald-900">
                          {formatEuro(group.totalReceived)}
                        </span>
                      </div>
                    </div>

                    <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 flex items-center gap-2">
                      <Clock className="w-4 h-4 text-amber-700" />
                      <div>
                        <span className="text-[10px] uppercase tracking-wider text-amber-800 block font-semibold">
                          Openstaand
                        </span>
                        <span className="text-sm font-display font-bold text-amber-900">
                          {formatEuro(group.totalOutstanding)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-gray-200 shadow-2xs">
                      <span className="text-xs font-semibold text-charcoal whitespace-nowrap">
                        Standaard bevestigen:
                      </span>
                      <input
                        type="datetime-local"
                        value={tripDeadlineValue}
                        onChange={(e) =>
                          setDeadlineDrafts((prev) => ({
                            ...prev,
                            [group.tripKey]: e.target.value,
                          }))
                        }
                        className="text-xs text-charcoal font-medium bg-gray-50 border border-gray-200 rounded-lg px-2 py-1 outline-none focus:border-[#1F4E37]"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingDeadlineTrip === group.tripKey}
                        onClick={() => handleSaveTripDeadline(group.tripKey)}
                        className="h-7 px-2.5 bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white text-xs rounded-lg"
                      >
                        {savingDeadlineTrip === group.tripKey ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : savedDeadlineTrip === group.tripKey ? (
                          <>
                            <Check className="w-3.5 h-3.5 mr-1" />
                            Opgeslagen
                          </>
                        ) : (
                          'Opslaan'
                        )}
                      </Button>
                    </div>

                    <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-gray-200 shadow-2xs">
                      <span className="text-xs font-semibold text-charcoal whitespace-nowrap">
                        Standaard betalen:
                      </span>
                      <input
                        type="datetime-local"
                        value={tripPaymentDeadlineValue}
                        onChange={(e) =>
                          setPaymentDeadlineDrafts((prev) => ({
                            ...prev,
                            [group.tripKey]: e.target.value,
                          }))
                        }
                        className="text-xs text-charcoal font-medium bg-gray-50 border border-gray-200 rounded-lg px-2 py-1 outline-none focus:border-[#1F4E37]"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingPaymentDeadlineTrip === group.tripKey}
                        onClick={() => handleSaveTripPaymentDeadline(group.tripKey)}
                        className="h-7 px-2.5 bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white text-xs rounded-lg"
                      >
                        {savingPaymentDeadlineTrip === group.tripKey ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : savedPaymentDeadlineTrip === group.tripKey ? (
                          <>
                            <Check className="w-3.5 h-3.5 mr-1" />
                            Opgeslagen
                          </>
                        ) : (
                          'Opslaan'
                        )}
                      </Button>
                    </div>
                  </div>
                </div>

                {/* Deelnemerslijst voor deze expeditie */}
                <div className="p-4 sm:p-6 space-y-4">
                  {filteredMembers.map((p) => {
                    const item = p.primary;
                    const fields = getModePaymentFields(item);
                    const draft = getDraftForPerson(p);
                    const personTxs = getTransactionsForPerson(p);
                    const isTxExpanded = !!expandedTxPersonIds[item.id];

                    const totaalNum = parseFloat(draft.totaal_bedrag) || 450;
                    const betaaldNum =
                      viewMode === 'test'
                        ? fields.betaald
                        : parseFloat(draft.betaald_bedrag) || 0;
                    const openstaandNum = Math.max(totaalNum - betaaldNum, 0);
                    const isSavingThis = savingPersonId === item.id;
                    const isSavedThis = savedPersonId === item.id;

                    const restDeadlineDisplay =
                      draft.uiterste_resterende_betaaldatum || defaultRestDeadline;

                    const paidDateFormatted = fields.betaaldatum
                      ? format(new Date(fields.betaaldatum), "d MMM yyyy 'om' HH:mm", {
                          locale: nl,
                        })
                      : 'Nog niet betaald';

                    const confirmedDateFormatted = item.reis_bevestigd_datum
                      ? format(new Date(item.reis_bevestigd_datum), "d MMM yyyy 'om' HH:mm", {
                          locale: nl,
                        })
                      : null;
                    const isTripConfirmed = Boolean(item.reis_bevestigd) || betaaldNum > 0;

                    return (
                      <div
                        key={`${viewMode}-${item.id}`}
                        className={`rounded-2xl border p-4 sm:p-5 transition-all space-y-4 ${
                          fields.status === 'Volledig betaald'
                            ? 'bg-emerald-50/40 border-emerald-300'
                            : fields.status === 'Voorschot betaald'
                              ? 'bg-green-50/40 border-green-300'
                              : fields.status === 'Betaling in verwerking'
                                ? 'bg-sky-50/40 border-sky-300'
                                : fields.status === 'Bevestigd (nog niet betaald)'
                                  ? 'bg-purple-50/35 border-purple-200'
                                  : fields.status === 'Geannuleerd' ||
                                      fields.status === 'Betaling mislukt' ||
                                      fields.status === 'Betaaltermijn verstreken'
                                    ? 'bg-red-50/30 border-red-200'
                                    : 'bg-gray-50/60 border-gray-200'
                        }`}
                      >
                        {/* Bovenste rij: Naam, Status, Voorwaarden, Transacties-knop, Formulier, Plaats vrijgeven */}
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-gray-200/70">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => onOpenDetail(item)}
                                className="font-display font-bold text-base sm:text-lg text-charcoal hover:text-purple-accent hover:underline"
                              >
                                {item.naam}
                              </button>

                              <span
                                title={
                                  confirmedDateFormatted
                                    ? `Deelname bevestigd op ${confirmedDateFormatted}`
                                    : undefined
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                                  isTripConfirmed
                                    ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                                    : item.geannuleerd
                                      ? 'bg-red-100 text-red-800 border border-red-300'
                                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                                }`}
                              >
                                {isTripConfirmed ? (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Deelname bevestigd
                                  </>
                                ) : item.geannuleerd ? (
                                  'Deelname geannuleerd'
                                ) : (
                                  <>
                                    <Clock className="w-3.5 h-3.5" />
                                    Nog niet bevestigd
                                  </>
                                )}
                              </span>

                              <Badge
                                className={`text-xs font-semibold ${getBetalingStatusColor(fields.status)}`}
                              >
                                {fields.status}
                              </Badge>

                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                                  item.bevestiging_voorwaarden_akkoord
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                    : 'bg-gray-100 text-gray-700 border border-gray-200'
                                }`}
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                Voorwaarden: {item.bevestiging_voorwaarden_akkoord ? 'Akkoord' : 'Nee'}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-soft">
                              <span>
                                <strong>Expeditie:</strong> {p.toegewezenReis}
                              </span>
                              {isTripConfirmed && confirmedDateFormatted && (
                                <span className="text-emerald-800">
                                  <strong>Bevestigd op:</strong> {confirmedDateFormatted}
                                </span>
                              )}
                              <span>
                                <strong>Betaaldatum:</strong> {paidDateFormatted}
                              </span>
                              <span>
                                <strong>Betaaldeadline (2e helft):</strong> {restDeadlineDisplay} (
                                {isFeb ? '1 maand' : '2 maanden'} voor vertrek)
                              </span>
                              {item.email && (
                                <span>
                                  <strong>E-mail:</strong> {item.email}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTxPersonIds((prev) => ({
                                  ...prev,
                                  [item.id]: !prev[item.id],
                                }))
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-lavender/30 border border-purple-accent/25 text-purple-accent text-xs font-semibold transition-colors"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              Mollie transacties ({personTxs.length})
                              <ChevronDown
                                className={`w-3.5 h-3.5 transition-transform ${
                                  isTxExpanded ? 'rotate-180' : ''
                                }`}
                              />
                            </button>

                            <button
                              type="button"
                              onClick={() => onOpenDetail(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white hover:bg-gray-100 border border-gray-200 text-xs font-medium text-charcoal transition-colors"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              Formulier
                            </button>

                            <button
                              type="button"
                              disabled={isSavingThis}
                              onClick={() => handleMarkCancelled(p)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                            >
                              <UserX className="w-3.5 h-3.5" />
                              Geannuleerd
                            </button>

                            <button
                              type="button"
                              disabled={isSavingThis}
                              onClick={() => handleReleaseSpot(p)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-medium transition-colors disabled:opacity-50"
                            >
                              <Undo2 className="w-3.5 h-3.5" />
                              Plaats vrijgeven
                            </button>
                          </div>
                        </div>

                        {/* Alle verplichte financiële velden per deelnemer */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3 items-end">
                          {/* 1. Totale reisprijs */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Totale reisprijs (€)
                            </label>
                            <input
                              type="number"
                              step="1"
                              value={draft.totaal_bedrag}
                              onChange={(e) =>
                                updatePersonDraft(p, { totaal_bedrag: e.target.value })
                              }
                              className="w-full px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs font-semibold text-charcoal outline-none focus:border-[#1F4E37]"
                            />
                          </div>

                          {/* 2. Reeds betaald bedrag */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Reeds betaald (€)
                            </label>
                            <div className="px-2.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
                              {formatEuro(betaaldNum)}
                            </div>
                          </div>

                          {/* 3. Openstaand bedrag */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Openstaand (€)
                            </label>
                            <div className="px-2.5 py-2 rounded-xl bg-gray-100 border border-gray-200 text-xs font-bold text-charcoal">
                              {formatEuro(openstaandNum)}
                            </div>
                          </div>

                          {/* 4. Betaaldatum */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Betaaldatum
                            </label>
                            <div className="px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs text-charcoal truncate">
                              {fields.betaaldatum
                                ? format(new Date(fields.betaaldatum), 'd MMM yyyy HH:mm', {
                                    locale: nl,
                                  })
                                : '—'}
                            </div>
                          </div>

                          {/* 5. Betaaldeadline 2e helft */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Betaaldeadline 2e helft
                            </label>
                            <input
                              type="text"
                              value={draft.uiterste_resterende_betaaldatum}
                              onChange={(e) =>
                                updatePersonDraft(p, {
                                  uiterste_resterende_betaaldatum: e.target.value,
                                })
                              }
                              className="w-full px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs text-charcoal outline-none focus:border-[#1F4E37]"
                            />
                          </div>

                          {/* 6. Mollie-transactie-ID */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Mollie-transactie-ID
                            </label>
                            <div className="px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs font-mono text-charcoal truncate">
                              {fields.mollieId || '—'}
                            </div>
                          </div>

                          {/* 7. Betaalstatus & Opslaan */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Betaalstatus
                            </label>
                            <div className="flex items-center gap-1.5">
                              {viewMode === 'live' ? (
                                <select
                                  value={draft.betaling_status}
                                  onChange={(e) =>
                                    updatePersonDraft(p, {
                                      betaling_status: e.target.value as BetalingStatus,
                                    })
                                  }
                                  className="w-full px-2 py-2 rounded-xl bg-white border border-gray-200 text-xs font-semibold text-charcoal outline-none focus:border-[#1F4E37]"
                                >
                                  {BETALING_STATUSSEN.map((st) => (
                                    <option key={st} value={st}>
                                      {st}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <div className="w-full px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs font-semibold text-charcoal truncate">
                                  {fields.status}
                                </div>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                disabled={isSavingThis}
                                onClick={() => handleSavePersonPayment(p)}
                                title="Sla prijs/deadline op"
                                className="h-8 px-3 bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white text-xs font-semibold rounded-xl shrink-0"
                              >
                                {isSavingThis ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : isSavedThis ? (
                                  <Check className="w-3.5 h-3.5" />
                                ) : (
                                  <Save className="w-3.5 h-3.5" />
                                )}
                              </Button>
                            </div>
                          </div>
                        </div>

                        {/* Individuele aftelklokjes per deelnemer (deelname bevestigen + betalen) */}
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2 border-t border-gray-200/70">
                          {/* Klokje 1: Deelname bevestigen */}
                          <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200/80 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="text-[11px] font-bold text-amber-950 flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 text-amber-700" />
                                Klokje 1: Deelname bevestigen vóór
                              </span>
                              <div className="flex items-center gap-1.5">
                                {item.uiterste_bevestigingsdatum && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-amber-200/70 text-amber-950 text-[10px] font-semibold">
                                    Individueel
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                                    formatRemainingBadge(draft.uiterste_bevestigingsdatum).expired
                                      ? 'bg-red-100 text-red-700'
                                      : 'bg-white text-amber-900 border border-amber-200'
                                  }`}
                                >
                                  {formatRemainingBadge(draft.uiterste_bevestigingsdatum).text}
                                </span>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="datetime-local"
                                value={draft.uiterste_bevestigingsdatum}
                                onChange={(e) =>
                                  updatePersonDraft(p, {
                                    uiterste_bevestigingsdatum: e.target.value,
                                  })
                                }
                                className="flex-1 min-w-[165px] px-2.5 py-1.5 rounded-lg bg-white border border-amber-300/80 text-xs font-medium text-charcoal outline-none focus:border-[#1F4E37]"
                              />
                              {[12, 24, 48].map((hrs) => (
                                <button
                                  key={hrs}
                                  type="button"
                                  onClick={() =>
                                    updatePersonDraft(p, {
                                      uiterste_bevestigingsdatum: addHoursFromNowLocal(hrs),
                                    })
                                  }
                                  title={`Zet op ${hrs} uur vanaf nu`}
                                  className="px-2 py-1.5 rounded-lg bg-white hover:bg-amber-100 border border-amber-300/80 text-[11px] font-semibold text-amber-950 transition-colors"
                                >
                                  +{hrs}u
                                </button>
                              ))}
                              <Button
                                type="button"
                                size="sm"
                                disabled={isSavingThis}
                                onClick={() => handleSavePersonPayment(p)}
                                className="h-7 px-3 bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-semibold rounded-lg shrink-0"
                              >
                                {isSavingThis ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : isSavedThis ? (
                                  <>
                                    <Check className="w-3 h-3 mr-1" />
                                    Opgeslagen
                                  </>
                                ) : (
                                  <>
                                    <Save className="w-3 h-3 mr-1" />
                                    Opslaan
                                  </>
                                )}
                              </Button>
                            </div>
                          </div>

                          {/* Klokje 2: Betaling afronden (voorschot / volledig) */}
                          <div className="p-3 rounded-xl bg-mint/35 border border-[#1F4E37]/20 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="text-[11px] font-bold text-[#1F4E37] flex items-center gap-1.5">
                                <CreditCard className="w-3.5 h-3.5 text-[#1F4E37]" />
                                Klokje 2: Betalen vóór (voorschot/volledig)
                              </span>
                              <div className="flex items-center gap-1.5">
                                {item.uiterste_betaaldatum && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-[#1F4E37]/15 text-[#1F4E37] text-[10px] font-semibold">
                                    Individueel
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                                    formatRemainingBadge(draft.uiterste_betaaldatum).expired
                                      ? 'bg-red-100 text-red-700'
                                      : 'bg-white text-[#1F4E37] border border-[#1F4E37]/20'
                                  }`}
                                >
                                  {formatRemainingBadge(draft.uiterste_betaaldatum).text}
                                </span>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="datetime-local"
                                value={draft.uiterste_betaaldatum}
                                onChange={(e) =>
                                  updatePersonDraft(p, {
                                    uiterste_betaaldatum: e.target.value,
                                  })
                                }
                                className="flex-1 min-w-[165px] px-2.5 py-1.5 rounded-lg bg-white border border-[#1F4E37]/25 text-xs font-medium text-charcoal outline-none focus:border-[#1F4E37]"
                              />
                              {[24, 48, 72].map((hrs) => (
                                <button
                                  key={hrs}
                                  type="button"
                                  onClick={() =>
                                    updatePersonDraft(p, {
                                      uiterste_betaaldatum: addHoursFromNowLocal(hrs),
                                    })
                                  }
                                  title={`Zet op ${hrs} uur vanaf nu`}
                                  className="px-2 py-1.5 rounded-lg bg-white hover:bg-mint/60 border border-[#1F4E37]/25 text-[11px] font-semibold text-[#1F4E37] transition-colors"
                                >
                                  +{hrs}u
                                </button>
                              ))}
                              <Button
                                type="button"
                                size="sm"
                                disabled={isSavingThis}
                                onClick={() => handleSavePersonPayment(p)}
                                className="h-7 px-3 bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white text-[11px] font-semibold rounded-lg shrink-0"
                              >
                                {isSavingThis ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : isSavedThis ? (
                                  <>
                                    <Check className="w-3 h-3 mr-1" />
                                    Opgeslagen
                                  </>
                                ) : (
                                  <>
                                    <Save className="w-3 h-3 mr-1" />
                                    Opslaan
                                  </>
                                )}
                              </Button>
                            </div>
                          </div>
                        </div>

                        {/* Uitklapbare lijst met alle Mollie-transacties van deze deelnemer */}
                        {isTxExpanded && (
                          <div className="mt-3 pt-3 border-t border-gray-200/80 space-y-2 animate-fadeIn">
                            <p className="text-xs font-bold uppercase tracking-wider text-charcoal/60">
                              Mollie transactiegeschiedenis ({viewMode === 'test' ? 'Testmodus' : 'Livemodus'})
                            </p>

                            {isLoadingTx ? (
                              <p className="text-xs text-gray-soft">Transacties laden...</p>
                            ) : personTxs.length === 0 ? (
                              <p className="text-xs text-gray-soft italic">
                                Nog geen Mollie-transacties ({viewMode}) geregistreerd voor deze deelnemer.
                              </p>
                            ) : (
                              <div className="space-y-2">
                                {personTxs.map((tx) => (
                                  <div
                                    key={tx.id}
                                    className="p-3 rounded-xl bg-white border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono font-bold text-charcoal">
                                        {tx.mollie_payment_id || tx.id.slice(0, 8)}
                                      </span>
                                      <Badge
                                        className={`text-[11px] font-semibold ${getMollieTxStatusBadgeClass(tx.status)}`}
                                      >
                                        {getMollieTxStatusLabel(tx.status)}
                                      </Badge>
                                      <span className="font-semibold text-charcoal">
                                        {formatEuro(tx.bedrag)} ({tx.payment_type})
                                      </span>
                                      {Number(tx.refunded_amount || 0) > 0 && (
                                        <span className="text-purple-700 font-semibold">
                                          • Terugbetaald: {formatEuro(tx.refunded_amount)}
                                        </span>
                                      )}
                                      {tx.method && (
                                        <span className="text-gray-soft">• {tx.method}</span>
                                      )}
                                      <span className="text-gray-soft">
                                        •{' '}
                                        {format(
                                          new Date(tx.paid_at || tx.created_at),
                                          'd MMM yyyy HH:mm',
                                          { locale: nl }
                                        )}
                                      </span>
                                    </div>

                                    {tx.mollie_payment_id && tx.mollie_mode === serverMollieMode && (
                                      <button
                                        type="button"
                                        disabled={syncingTxId === tx.mollie_payment_id}
                                        onClick={() => handleSyncSingleTx(tx.mollie_payment_id!)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-lavender/40 hover:bg-lavender text-purple-accent font-semibold transition-colors disabled:opacity-50 shrink-0"
                                      >
                                        <RefreshCw
                                          className={`w-3 h-3 ${
                                            syncingTxId === tx.mollie_payment_id
                                              ? 'animate-spin'
                                              : ''
                                          }`}
                                        />
                                        Sync met Mollie
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
