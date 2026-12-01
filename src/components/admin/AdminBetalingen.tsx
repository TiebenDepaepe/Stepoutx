import { useEffect, useMemo, useState } from 'react';
import type { Inschrijving, BetalingStatus } from '@/types/inschrijving';
import {
  BETALING_STATUSSEN,
  getBetalingStatusColor,
  getAllReisDeadlines,
  saveReisDeadline,
  updateDeelnemerBetalingAdmin,
  calculateDefaultRemainingPaymentDate,
} from '@/services/inschrijvingenService';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Euro,
  Eye,
  Loader2,
  Save,
  Search,
  ShieldCheck,
  Undo2,
  Users,
  AlertTriangle,
} from 'lucide-react';
import { format } from 'date-fns';
import { nl } from 'date-fns/locale';

interface AdminBetalingenProps {
  inschrijvingen: Inschrijving[];
  onOpenDetail: (inschrijving: Inschrijving) => void;
  onRefresh: () => void;
}

const DEFAULT_DEADLINE_ISO = '2026-12-02T21:00';

const CHRONOLOGICAL_WEEKS = [
  '31 januari - 5 februari',
  '1 - 6 februari',
  '28 maart - 2 april',
  '29 maart - 3 april',
  '5 - 10 april',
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
  return (naam || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function toDatetimeLocalValue(isoString?: string | null): string {
  if (!isoString) return DEFAULT_DEADLINE_ISO;
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return DEFAULT_DEADLINE_ISO;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [reisDeadlines, setReisDeadlines] = useState<Record<string, string>>({});
  const [deadlineDrafts, setDeadlineDrafts] = useState<Record<string, string>>({});
  const [savingDeadlineTrip, setSavingDeadlineTrip] = useState<string | null>(null);
  const [savedDeadlineTrip, setSavedDeadlineTrip] = useState<string | null>(null);

  const [savingPersonId, setSavingPersonId] = useState<string | null>(null);
  const [savedPersonId, setSavedPersonId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Lokale drafts per deelnemer voor directe bewerking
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
        uiterste_resterende_betaaldatum: string;
      }
    >
  >({});

  useEffect(() => {
    getAllReisDeadlines().then((data) => {
      setReisDeadlines(data);
      const localMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(data)) {
        localMap[k] = toDatetimeLocalValue(v);
      }
      setDeadlineDrafts(localMap);
    });
  }, []);

  // Groepeer alle geselecteerde (ingedeelde) deelnemers per unieke persoon
  const selectedParticipants = useMemo<SelectedPersonGroup[]>(() => {
    const map = new Map<string, SelectedPersonGroup>();

    for (const item of inschrijvingen) {
      if (!item.toegewezen_reis || !item.toegewezen_reis.trim()) continue;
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
        // Gebruik de rij met een e-mailadres als primary indien beschikbaar
        if (!existing.primary.email && item.email) {
          existing.primary = {
            ...item,
            toegewezen_reis: existing.toegewezenReis,
            betaling_status: existing.primary.betaling_status || item.betaling_status,
            totaal_bedrag: existing.primary.totaal_bedrag ?? item.totaal_bedrag,
            betaald_bedrag: existing.primary.betaald_bedrag ?? item.betaald_bedrag,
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

      for (const m of members) {
        const due = Number(m.primary.totaal_bedrag ?? 450);
        const paid = Number(m.primary.betaald_bedrag ?? 0);
        totalDue += due;
        totalReceived += paid;
        if (
          m.primary.betaling_status === 'Voorschot betaald' ||
          m.primary.betaling_status === 'Volledig betaald' ||
          paid >= 250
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
      };
    });
  }, [selectedParticipants]);

  // Globale financiële totalen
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
    const existing = personDrafts[p.primary.id];
    if (existing) return existing;

    const tripDeadlineIso =
      reisDeadlines[p.toegewezenReis] ||
      reisDeadlines[getBaseWeek(p.toegewezenReis)] ||
      '2026-12-02T21:00:00+01:00';

    return {
      betaling_status: (p.primary.betaling_status || 'Wacht op bevestiging') as BetalingStatus,
      totaal_bedrag: String(p.primary.totaal_bedrag ?? 450),
      betaald_bedrag: String(p.primary.betaald_bedrag ?? 0),
      betaaldatum: p.primary.betaaldatum ? toDatetimeLocalValue(p.primary.betaaldatum) : '',
      mollie_transactienummer: p.primary.mollie_transactienummer || '',
      uiterste_bevestigingsdatum: toDatetimeLocalValue(
        p.primary.uiterste_bevestigingsdatum || tripDeadlineIso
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
    const current = getDraftForPerson(p);
    setPersonDrafts((prev) => ({
      ...prev,
      [p.primary.id]: { ...current, ...patch },
    }));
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

  const handleSavePersonPayment = async (
    p: SelectedPersonGroup,
    overridePatch?: Partial<{
      betaling_status: BetalingStatus;
      totaal_bedrag: number;
      betaald_bedrag: number;
      betaaldatum: string | null;
      mollie_transactienummer: string | null;
      uiterste_bevestigingsdatum: string | null;
      uiterste_resterende_betaaldatum: string | null;
    }>
  ) => {
    const draft = getDraftForPerson(p);
    const totaal = overridePatch?.totaal_bedrag ?? (parseFloat(draft.totaal_bedrag) || 450);
    const betaald = overridePatch?.betaald_bedrag ?? (parseFloat(draft.betaald_bedrag) || 0);
    const status = overridePatch?.betaling_status ?? draft.betaling_status;
    const betaaldatum =
      overridePatch?.betaaldatum !== undefined
        ? overridePatch.betaaldatum
        : draft.betaaldatum
          ? new Date(draft.betaaldatum).toISOString()
          : null;
    const uitersteBevestiging =
      overridePatch?.uiterste_bevestigingsdatum !== undefined
        ? overridePatch.uiterste_bevestigingsdatum
        : draft.uiterste_bevestigingsdatum
          ? new Date(draft.uiterste_bevestigingsdatum).toISOString()
          : null;

    setSavingPersonId(p.primary.id);
    setErrorMsg(null);

    const { success, error } = await updateDeelnemerBetalingAdmin(p.allIds, {
      betaling_status: status,
      totaal_bedrag: totaal,
      betaald_bedrag: betaald,
      betaaldatum,
      mollie_transactienummer:
        overridePatch?.mollie_transactienummer !== undefined
          ? overridePatch.mollie_transactienummer
          : draft.mollie_transactienummer.trim() || null,
      uiterste_bevestigingsdatum: uitersteBevestiging,
      uiterste_resterende_betaaldatum:
        overridePatch?.uiterste_resterende_betaaldatum !== undefined
          ? overridePatch.uiterste_resterende_betaaldatum
          : draft.uiterste_resterende_betaaldatum.trim() || null,
    });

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

  const handleQuickMarkPaid = async (p: SelectedPersonGroup, type: 'voorschot' | 'volledig') => {
    const draft = getDraftForPerson(p);
    const totaal = parseFloat(draft.totaal_bedrag) || 450;
    const betaald = type === 'voorschot' ? 250 : totaal;
    const status: BetalingStatus = type === 'voorschot' ? 'Voorschot betaald' : 'Volledig betaald';
    const nowIso = new Date().toISOString();

    updatePersonDraft(p, {
      betaling_status: status,
      betaald_bedrag: String(betaald),
      betaaldatum: toDatetimeLocalValue(nowIso),
    });

    await handleSavePersonPayment(p, {
      betaling_status: status,
      totaal_bedrag: totaal,
      betaald_bedrag: betaald,
      betaaldatum: p.primary.betaaldatum || nowIso,
    });
  };

  const handleExtendDeadline3Days = async (p: SelectedPersonGroup) => {
    const draft = getDraftForPerson(p);
    const baseDate = draft.uiterste_bevestigingsdatum
      ? new Date(draft.uiterste_bevestigingsdatum)
      : new Date();
    const startFrom = baseDate.getTime() < Date.now() ? new Date() : baseDate;
    const extended = new Date(startFrom.getTime() + 3 * 24 * 60 * 60 * 1000);
    extended.setHours(23, 59, 0, 0);

    const newStatus: BetalingStatus =
      draft.betaling_status === 'Betaaltermijn verstreken'
        ? p.primary.bevestiging_voorwaarden_akkoord
          ? 'Algemene voorwaarden aanvaard'
          : 'Wacht op bevestiging'
        : draft.betaling_status;

    updatePersonDraft(p, {
      uiterste_bevestigingsdatum: toDatetimeLocalValue(extended.toISOString()),
      betaling_status: newStatus,
    });

    await handleSavePersonPayment(p, {
      uiterste_bevestigingsdatum: extended.toISOString(),
      betaling_status: newStatus,
    });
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
        {/* Top Samenvatting & Globale Financiële Kaarten */}
        <div className="bg-white rounded-3xl p-5 sm:p-6 shadow-soft border border-gray-100 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-display font-bold text-charcoal flex items-center gap-2.5">
                <CreditCard className="w-7 h-7 text-[#1F4E37]" />
                Bevestigingen & Betalingen
              </h1>
              <p className="text-sm text-gray-soft mt-1">
                Overzicht van wie de algemene voorwaarden heeft aanvaard, wie het voorschot (€250) of volledige bedrag (€450) heeft betaald, en het financieel overzicht per expeditie.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="px-4 py-3 rounded-2xl bg-mint/45 border border-[#1F4E37]/20">
                <p className="text-[11px] uppercase tracking-wider text-[#1F4E37] font-semibold">
                  Totaal ontvangen
                </p>
                <p className="text-xl font-display font-bold text-[#1F4E37]">
                  €{globalTotals.totalReceived.toLocaleString('nl-BE')}
                </p>
              </div>

              <div className="px-4 py-3 rounded-2xl bg-amber-50 border border-amber-200">
                <p className="text-[11px] uppercase tracking-wider text-amber-800 font-semibold">
                  Openstaand bedrag
                </p>
                <p className="text-xl font-display font-bold text-amber-900">
                  €{globalTotals.totalOutstanding.toLocaleString('nl-BE')}
                </p>
              </div>

              <div className="px-4 py-3 rounded-2xl bg-emerald-50 border border-emerald-200">
                <p className="text-[11px] uppercase tracking-wider text-emerald-800 font-semibold">
                  Bevestigd (Betaald)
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
                Alle geselecteerden ({selectedParticipants.length})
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
              {BETALING_STATUSSEN.map((st) => (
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
                placeholder="Zoek deelnemer of expeditie..."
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
            const filteredMembers = group.members.filter((m) => {
              const draft = getDraftForPerson(m);
              const isPaid =
                draft.betaling_status === 'Voorschot betaald' ||
                draft.betaling_status === 'Volledig betaald' ||
                (parseFloat(draft.betaald_bedrag) || 0) >= 250;

              if (statusFilter === 'paid' && !isPaid) return false;
              if (statusFilter === 'unpaid' && isPaid) return false;
              if (
                statusFilter !== 'all' &&
                statusFilter !== 'paid' &&
                statusFilter !== 'unpaid' &&
                draft.betaling_status !== statusFilter
              ) {
                return false;
              }

              if (searchQuery.trim()) {
                const q = searchQuery.trim().toLowerCase();
                const matchNaam = (m.primary.naam || '').toLowerCase().includes(q);
                const matchReis = group.tripKey.toLowerCase().includes(q);
                const matchMollie = (m.primary.mollie_transactienummer || '')
                  .toLowerCase()
                  .includes(q);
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
                  '2026-12-02T21:00:00+01:00'
              );

            return (
              <div
                key={group.tripKey}
                className="bg-white rounded-3xl shadow-soft border border-gray-100 overflow-hidden"
              >
                {/* Expeditie Header + Financieel Overzicht van deze expeditie */}
                <div className="px-5 sm:px-7 py-5 bg-gradient-to-r from-white via-mint/20 to-lavender/20 border-b border-gray-100 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="w-9 h-9 rounded-xl bg-[#1F4E37] text-mint flex items-center justify-center shrink-0">
                        <Calendar className="w-4 h-4" />
                      </span>
                      <h2 className="text-lg sm:text-xl font-display font-bold text-charcoal">
                        Expeditie: {group.tripKey}
                      </h2>
                      <Badge className="bg-[#1F4E37] text-mint border-[#1F4E37] text-xs font-semibold">
                        <Users className="w-3.5 h-3.5 mr-1" />
                        {group.confirmedCount} / {group.members.length} bevestigd
                      </Badge>
                    </div>
                  </div>

                  {/* Financieel overzicht per expeditie + Deadline per expeditie */}
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-2">
                      <Euro className="w-4 h-4 text-emerald-700" />
                      <div>
                        <span className="text-[10px] uppercase tracking-wider text-emerald-800 block font-semibold">
                          Ontvangen
                        </span>
                        <span className="text-sm font-display font-bold text-emerald-900">
                          €{group.totalReceived.toLocaleString('nl-BE')}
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
                          €{group.totalOutstanding.toLocaleString('nl-BE')}
                        </span>
                      </div>
                    </div>

                    {/* Deadline per expeditie aanpassen */}
                    <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-gray-200 shadow-2xs">
                      <span className="text-xs font-semibold text-charcoal whitespace-nowrap">
                        Deadline expeditie:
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
                  </div>
                </div>

                {/* Deelnemerslijst voor deze expeditie */}
                <div className="p-4 sm:p-6 space-y-4">
                  {filteredMembers.map((p) => {
                    const item = p.primary;
                    const draft = getDraftForPerson(p);
                    const totaalNum = parseFloat(draft.totaal_bedrag) || 450;
                    const betaaldNum = parseFloat(draft.betaald_bedrag) || 0;
                    const openstaandNum = Math.max(totaalNum - betaaldNum, 0);
                    const isSavingThis = savingPersonId === item.id;
                    const isSavedThis = savedPersonId === item.id;

                    const hasAcceptedConfirmationTerms = !!item.bevestiging_voorwaarden_akkoord;
                    const acceptedAtFormatted = item.bevestiging_voorwaarden_datum
                      ? format(new Date(item.bevestiging_voorwaarden_datum), "d MMM yyyy 'om' HH:mm", {
                          locale: nl,
                        })
                      : item.akkoord_voorwaarden
                        ? `Bij inschrijving (${format(new Date(item.created_at), 'd MMM yyyy', { locale: nl })})`
                        : 'Nog niet bevestigd op betaalpagina';

                    return (
                      <div
                        key={item.id}
                        className={`rounded-2xl border p-4 sm:p-5 transition-all space-y-4 ${
                          draft.betaling_status === 'Volledig betaald'
                            ? 'bg-emerald-50/40 border-emerald-300'
                            : draft.betaling_status === 'Voorschot betaald'
                              ? 'bg-green-50/40 border-green-300'
                              : draft.betaling_status === 'Bevestigd (nog niet betaald)'
                                ? 'bg-purple-50/40 border-purple-300'
                                : draft.betaling_status === 'Geannuleerd' ||
                                    draft.betaling_status === 'Betaaltermijn verstreken' ||
                                    draft.betaling_status === 'Betaling mislukt'
                                  ? 'bg-red-50/30 border-red-200'
                                  : 'bg-gray-50/60 border-gray-200'
                        }`}
                      >
                        {/* Bovenste balk: Naam, Status, Snelle actieknoppen */}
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

                              <Badge className={`text-xs font-semibold ${getBetalingStatusColor(draft.betaling_status)}`}>
                                {draft.betaling_status}
                              </Badge>

                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                                  hasAcceptedConfirmationTerms
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                    : 'bg-gray-100 text-gray-700 border border-gray-200'
                                }`}
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                Algemene voorwaarden aanvaard: {hasAcceptedConfirmationTerms ? 'Ja' : 'Nee'}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-soft">
                              <span>
                                <strong>Toegewezen expeditie:</strong> {p.toegewezenReis}
                              </span>
                              <span>
                                <strong>Datum & tijdstip akkoord:</strong> {acceptedAtFormatted}
                              </span>
                              {item.email && (
                                <span>
                                  <strong>E-mail:</strong> {item.email}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Snelle 1-klik acties */}
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={isSavingThis}
                              onClick={() => handleQuickMarkPaid(p, 'voorschot')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-green-600 hover:bg-green-700 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Voorschot betaald (€250)
                            </button>

                            <button
                              type="button"
                              disabled={isSavingThis}
                              onClick={() => handleQuickMarkPaid(p, 'volledig')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Volledig betaald (€{totaalNum})
                            </button>

                            <button
                              type="button"
                              disabled={isSavingThis}
                              onClick={() => handleExtendDeadline3Days(p)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-semibold transition-colors disabled:opacity-50"
                              title="Verleng de bevestigingsdeadline voor deze deelnemer met 3 dagen"
                            >
                              <Clock className="w-3.5 h-3.5" />
                              Verleng deadline (+3d)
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
                              onClick={() => handleReleaseSpot(p)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-medium transition-colors disabled:opacity-50"
                              title="Haal deze deelnemer uit de reis en geef de plaats opnieuw vrij"
                            >
                              <Undo2 className="w-3.5 h-3.5" />
                              Plaats vrijgeven
                            </button>
                          </div>
                        </div>

                        {/* Alle bewerkbare financiële & deadline velden per deelnemer */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-3 items-end">
                          {/* 1. Status van de inschrijving */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Betalingsstatus
                            </label>
                            <select
                              value={draft.betaling_status}
                              onChange={(e) =>
                                updatePersonDraft(p, {
                                  betaling_status: e.target.value as BetalingStatus,
                                })
                              }
                              className="w-full px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs font-semibold text-charcoal outline-none focus:border-[#1F4E37]"
                            >
                              {BETALING_STATUSSEN.map((st) => (
                                <option key={st} value={st}>
                                  {st}
                                </option>
                              ))}
                            </select>
                          </div>

                          {/* 2. Totaal verschuldigd bedrag */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Totaal bedrag (€)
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

                          {/* 3. Reeds betaald bedrag */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Reeds betaald (€)
                            </label>
                            <input
                              type="number"
                              step="1"
                              value={draft.betaald_bedrag}
                              onChange={(e) =>
                                updatePersonDraft(p, { betaald_bedrag: e.target.value })
                              }
                              className="w-full px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs font-semibold text-emerald-800 outline-none focus:border-[#1F4E37]"
                            />
                          </div>

                          {/* 4. Openstaand bedrag (automatisch berekend) */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Openstaand (€)
                            </label>
                            <div className="px-2.5 py-2 rounded-xl bg-gray-100 border border-gray-200 text-xs font-bold text-charcoal">
                              €{openstaandNum.toFixed(2).replace('.00', '')}
                            </div>
                          </div>

                          {/* 5. Betaaldatum */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Betaaldatum
                            </label>
                            <input
                              type="datetime-local"
                              value={draft.betaaldatum}
                              onChange={(e) =>
                                updatePersonDraft(p, { betaaldatum: e.target.value })
                              }
                              className="w-full px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs text-charcoal outline-none focus:border-[#1F4E37]"
                            />
                          </div>

                          {/* 6. Mollie transactienummer */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Mollie transactienr.
                            </label>
                            <input
                              type="text"
                              value={draft.mollie_transactienummer}
                              onChange={(e) =>
                                updatePersonDraft(p, {
                                  mollie_transactienummer: e.target.value,
                                })
                              }
                              placeholder="bv. tr_..."
                              className="w-full px-2.5 py-2 rounded-xl bg-white border border-gray-200 text-xs text-charcoal outline-none focus:border-[#1F4E37]"
                            />
                          </div>

                          {/* 7. Uiterste bevestigings-/betaaldatum + Opslaan */}
                          <div>
                            <label className="block text-[11px] font-semibold text-charcoal/70 mb-1">
                              Uiterste betaaldatum
                            </label>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="datetime-local"
                                value={draft.uiterste_bevestigingsdatum}
                                onChange={(e) =>
                                  updatePersonDraft(p, {
                                    uiterste_bevestigingsdatum: e.target.value,
                                  })
                                }
                                className="w-full px-2 py-2 rounded-xl bg-white border border-gray-200 text-xs text-charcoal outline-none focus:border-[#1F4E37]"
                              />
                              <Button
                                type="button"
                                size="sm"
                                disabled={isSavingThis}
                                onClick={() => handleSavePersonPayment(p)}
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
