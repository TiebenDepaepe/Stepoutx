import { useMemo, useState } from 'react';
import type { Inschrijving } from '@/types/inschrijving';
import {
  setDeelnemerGeannuleerd,
  updateInschrijvingNotitiesForIds,
} from '@/services/inschrijvingenService';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  AlertTriangle,
  Calendar,
  Check,
  Eye,
  Loader2,
  Mail,
  Phone,
  Plus,
  RotateCcw,
  Save,
  Search,
  UserX,
  XCircle,
} from 'lucide-react';
import { format } from 'date-fns';
import { nl } from 'date-fns/locale';

interface AdminGeannuleerdProps {
  inschrijvingen: Inschrijving[];
  onOpenDetail: (inschrijving: Inschrijving) => void;
  onRefresh: () => void;
}

interface PersonEntry {
  key: string;
  primary: Inschrijving;
  allIds: string[];
  isCancelled: boolean;
  cancelledAt: string | null;
  trip: string | null;
}

function normalizePersonName(naam?: string | null): string {
  return (naam || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function formatEuro(amount: number): string {
  const fixed = Number(amount || 0).toFixed(2);
  return `€${fixed.endsWith('.00') ? fixed.slice(0, -3) : fixed.replace('.', ',')}`;
}

export function isInschrijvingGeannuleerd(item: Inschrijving): boolean {
  return item.geannuleerd === true || item.betaling_status === 'Geannuleerd';
}

export function AdminGeannuleerd({
  inschrijvingen,
  onOpenDetail,
  onRefresh,
}: AdminGeannuleerdProps) {
  const [searchCancelled, setSearchCancelled] = useState('');
  const [addSearch, setAddSearch] = useState('');
  const [busyPersonKey, setBusyPersonKey] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingNoteKey, setSavingNoteKey] = useState<string | null>(null);
  const [savedNoteKey, setSavedNoteKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Groepeer alle inschrijvingen per unieke persoon
  const allPersons = useMemo<PersonEntry[]>(() => {
    const map = new Map<string, PersonEntry>();

    for (const item of inschrijvingen) {
      const normName = normalizePersonName(item.naam);
      const emailLower = (item.email || '').trim().toLowerCase();
      const key = normName || (emailLower ? `email:${emailLower}` : item.id);
      const itemCancelled = isInschrijvingGeannuleerd(item);
      const existing = map.get(key);

      if (!existing) {
        map.set(key, {
          key,
          primary: item,
          allIds: [item.id],
          isCancelled: itemCancelled,
          cancelledAt: item.geannuleerd_datum || null,
          trip: item.toegewezen_reis?.trim() || null,
        });
      } else {
        if (!existing.allIds.includes(item.id)) {
          existing.allIds.push(item.id);
        }
        if (itemCancelled) {
          existing.isCancelled = true;
        }
        if (!existing.cancelledAt && item.geannuleerd_datum) {
          existing.cancelledAt = item.geannuleerd_datum;
        }
        if (!existing.trip && item.toegewezen_reis?.trim()) {
          existing.trip = item.toegewezen_reis.trim();
        }
        // Verrijk profiel met e-mail / gsm / notities als de primaire rij die mist
        existing.primary = {
          ...existing.primary,
          email: existing.primary.email || item.email,
          gsm: existing.primary.gsm || item.gsm,
          notities: existing.primary.notities || item.notities,
          betaald_bedrag: Math.max(
            Number(existing.primary.betaald_bedrag ?? 0),
            Number(item.betaald_bedrag ?? 0)
          ),
          mollie_transactienummer:
            existing.primary.mollie_transactienummer || item.mollie_transactienummer,
        };
      }
    }

    return Array.from(map.values());
  }, [inschrijvingen]);

  const cancelledPersons = useMemo(() => {
    return allPersons
      .filter((p) => p.isCancelled)
      .filter((p) => {
        if (!searchCancelled.trim()) return true;
        const q = searchCancelled.trim().toLowerCase();
        return (
          (p.primary.naam || '').toLowerCase().includes(q) ||
          (p.primary.email || '').toLowerCase().includes(q) ||
          (p.trip || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const timeA = a.cancelledAt ? new Date(a.cancelledAt).getTime() : 0;
        const timeB = b.cancelledAt ? new Date(b.cancelledAt).getTime() : 0;
        if (timeA !== timeB) return timeB - timeA;
        return (a.primary.naam || '').localeCompare(b.primary.naam || '');
      });
  }, [allPersons, searchCancelled]);

  // Zoekresultaten om iemand handmatig op Geannuleerd te zetten
  const addCandidates = useMemo(() => {
    const q = addSearch.trim().toLowerCase();
    if (!q) return [];
    return allPersons
      .filter((p) => !p.isCancelled)
      .filter(
        (p) =>
          (p.primary.naam || '').toLowerCase().includes(q) ||
          (p.primary.email || '').toLowerCase().includes(q) ||
          (p.trip || '').toLowerCase().includes(q)
      )
      .sort((a, b) => {
        // Personen die al in een reis zitten bovenaan tonen
        if (Boolean(a.trip) !== Boolean(b.trip)) return a.trip ? -1 : 1;
        return (a.primary.naam || '').localeCompare(b.primary.naam || '');
      })
      .slice(0, 10);
  }, [allPersons, addSearch]);

  const handleMarkCancelled = async (person: PersonEntry) => {
    setBusyPersonKey(person.key);
    setErrorMsg(null);
    const { success, error } = await setDeelnemerGeannuleerd(person.allIds, true);
    setBusyPersonKey(null);
    if (!success) {
      setErrorMsg(error?.message || 'Kon deelnemer niet op Geannuleerd zetten.');
      return;
    }
    setAddSearch('');
    onRefresh();
  };

  const handleRestore = async (person: PersonEntry) => {
    const confirmed = window.confirm(
      `Weet je zeker dat je ${person.primary.naam} wilt herstellen van de Geannuleerd-lijst?`
    );
    if (!confirmed) return;

    setBusyPersonKey(person.key);
    setErrorMsg(null);
    const hasPaid = Number(person.primary.betaald_bedrag ?? 0) > 0;
    const { success, error } = await setDeelnemerGeannuleerd(person.allIds, false, hasPaid);
    setBusyPersonKey(null);
    if (!success) {
      setErrorMsg(error?.message || 'Kon deelnemer niet herstellen.');
      return;
    }
    onRefresh();
  };

  const handleSaveNote = async (person: PersonEntry) => {
    const noteText =
      noteDrafts[person.key] !== undefined ? noteDrafts[person.key] : person.primary.notities || '';
    setSavingNoteKey(person.key);
    setErrorMsg(null);
    const { success, error } = await updateInschrijvingNotitiesForIds(person.allIds, noteText.trim());
    setSavingNoteKey(null);

    if (!success) {
      setErrorMsg(error?.message || 'Kon notitie niet opslaan.');
      return;
    }

    setSavedNoteKey(person.key);
    setTimeout(() => {
      setSavedNoteKey((prev) => (prev === person.key ? null : prev));
    }, 2000);
    onRefresh();
  };

  return (
    <div className="h-[calc(100vh-64px)] overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-soft border border-red-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-red-100 text-red-700 flex items-center justify-center shrink-0">
              <UserX className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-2xl sm:text-3xl font-display font-bold text-charcoal">
                  Geannuleerde deelnemers
                </h1>
                <Badge className="bg-red-100 text-red-800 border-red-200 text-sm font-bold px-3 py-0.5">
                  {cancelledPersons.length} geannuleerd
                </Badge>
              </div>
              <p className="text-sm text-gray-soft mt-1">
                Iedereen die zelf geannuleerd heeft via de bevestigingspagina of die jij handmatig op geannuleerd zet, verschijnt hier en wordt automatisch uit de actieve reizen en betaallijsten gehaald.
              </p>
            </div>
          </div>
        </div>

        {errorMsg && (
          <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Handmatig iemand op Geannuleerd zetten */}
        <div className="bg-white rounded-3xl p-5 sm:p-6 shadow-soft border border-gray-100 space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
              <Plus className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-display font-bold text-charcoal">
                Deelnemer toevoegen aan Geannuleerd
              </h2>
              <p className="text-xs text-gray-soft">
                Zoek op naam, e-mailadres of expeditie om iemand met 1 klik op de geannuleerde lijst te plaatsen.
              </p>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-gray-soft absolute left-3.5 top-1/2 -translate-y-1/2" />
            <Input
              value={addSearch}
              onChange={(e) => setAddSearch(e.target.value)}
              placeholder="Typ een naam, e-mailadres of reisdatum om toe te voegen..."
              className="pl-10 bg-gray-50 border-gray-200 rounded-xl"
            />
          </div>

          {addSearch.trim() && (
            <div className="border border-gray-200 rounded-2xl divide-y divide-gray-100 overflow-hidden">
              {addCandidates.length === 0 ? (
                <p className="p-4 text-xs sm:text-sm text-gray-soft text-center">
                  Geen actieve deelnemers gevonden voor &ldquo;{addSearch}&rdquo;.
                </p>
              ) : (
                addCandidates.map((person) => (
                  <div
                    key={person.key}
                    className="p-3.5 bg-white hover:bg-gray-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-sm text-charcoal">
                          {person.primary.naam}
                        </span>
                        {person.trip ? (
                          <Badge className="bg-mint/60 text-[#1F4E37] border-[#1F4E37]/20 text-[11px]">
                            <Calendar className="w-3 h-3 mr-1" />
                            {person.trip}
                          </Badge>
                        ) : (
                          <Badge className="bg-gray-100 text-gray-600 border-gray-200 text-[11px]">
                            Niet ingedeeld
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-gray-soft">
                        {person.primary.email || 'Geen e-mail'}
                        {person.primary.gsm ? ` • ${person.primary.gsm}` : ''}
                      </p>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      disabled={busyPersonKey === person.key}
                      onClick={() => handleMarkCancelled(person)}
                      className="bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-xl shrink-0"
                    >
                      {busyPersonKey === person.key ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                      ) : (
                        <UserX className="w-3.5 h-3.5 mr-1.5" />
                      )}
                      Zet op Geannuleerd
                    </Button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Lijst van geannuleerde deelnemers */}
        <div className="bg-white rounded-3xl shadow-soft border border-gray-100 overflow-hidden">
          <div className="p-5 sm:p-6 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-lg font-display font-bold text-charcoal">
              Overzicht geannuleerde deelnemers
            </h2>
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-gray-soft absolute left-3.5 top-1/2 -translate-y-1/2" />
              <Input
                value={searchCancelled}
                onChange={(e) => setSearchCancelled(e.target.value)}
                placeholder="Zoek in geannuleerden..."
                className="pl-9 bg-gray-50 border-gray-200 rounded-xl"
              />
            </div>
          </div>

          {cancelledPersons.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-gray-100 text-gray-400 flex items-center justify-center mx-auto">
                <XCircle className="w-6 h-6" />
              </div>
              <p className="font-semibold text-charcoal">Nog geen geannuleerde deelnemers</p>
              <p className="text-xs sm:text-sm text-gray-soft max-w-md mx-auto">
                Zodra iemand zelf annuleert of jij hierboven (of vanuit Betalingen) iemand op geannuleerd zet, verschijnt die persoon automatisch hier.
              </p>
            </div>
          ) : (
            <div className="p-4 sm:p-6 space-y-4">
              {cancelledPersons.map((person) => {
                const item = person.primary;
                const cancelledDateFormatted = person.cancelledAt
                  ? format(new Date(person.cancelledAt), "d MMM yyyy 'om' HH:mm", { locale: nl })
                  : 'Datum onbekend';
                const paidAmount = Number(item.betaald_bedrag ?? 0);
                const noteValue =
                  noteDrafts[person.key] !== undefined
                    ? noteDrafts[person.key]
                    : item.notities || '';

                return (
                  <div
                    key={person.key}
                    className="rounded-2xl border border-red-200 bg-red-50/30 p-4 sm:p-5 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenDetail(item)}
                            className="font-display font-bold text-base sm:text-lg text-charcoal hover:text-purple-accent hover:underline"
                          >
                            {item.naam}
                          </button>
                          <Badge className="bg-red-100 text-red-800 border-red-300 text-xs font-semibold">
                            <XCircle className="w-3.5 h-3.5 mr-1" />
                            Geannuleerd
                          </Badge>
                          {person.trip && (
                            <Badge className="bg-white text-charcoal border-gray-200 text-xs font-semibold">
                              <Calendar className="w-3.5 h-3.5 mr-1 text-gray-500" />
                              Was ingedeeld in: {person.trip}
                            </Badge>
                          )}
                          {paidAmount > 0 && (
                            <Badge className="bg-amber-100 text-amber-900 border-amber-300 text-xs font-semibold">
                              Reeds betaald: {formatEuro(paidAmount)}
                            </Badge>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-soft">
                          <span>
                            <strong>Geannuleerd op:</strong> {cancelledDateFormatted}
                          </span>
                          {item.email && (
                            <span className="inline-flex items-center gap-1">
                              <Mail className="w-3 h-3" />
                              {item.email}
                            </span>
                          )}
                          {item.gsm && (
                            <span className="inline-flex items-center gap-1">
                              <Phone className="w-3 h-3" />
                              {item.gsm}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onOpenDetail(item)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-gray-100 border border-gray-200 text-xs font-medium text-charcoal transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Formulier
                        </button>

                        <button
                          type="button"
                          disabled={busyPersonKey === person.key}
                          onClick={() => handleRestore(person)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-semibold transition-colors disabled:opacity-50"
                        >
                          {busyPersonKey === person.key ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                          Herstellen
                        </button>
                      </div>
                    </div>

                    {/* Notitie / reden van annulering */}
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-red-200/60">
                      <input
                        type="text"
                        value={noteValue}
                        onChange={(e) =>
                          setNoteDrafts((prev) => ({
                            ...prev,
                            [person.key]: e.target.value,
                          }))
                        }
                        placeholder="Notitie of reden van annulering..."
                        className="flex-1 px-3 py-1.5 rounded-xl bg-white border border-gray-200 text-xs text-charcoal outline-none focus:border-purple-accent"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingNoteKey === person.key}
                        onClick={() => handleSaveNote(person)}
                        className="h-8 px-3 bg-charcoal hover:bg-charcoal/90 text-white text-xs rounded-xl shrink-0"
                      >
                        {savingNoteKey === person.key ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : savedNoteKey === person.key ? (
                          <>
                            <Check className="w-3.5 h-3.5 mr-1" />
                            Opgeslagen
                          </>
                        ) : (
                          <>
                            <Save className="w-3.5 h-3.5 mr-1" />
                            Notitie opslaan
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
