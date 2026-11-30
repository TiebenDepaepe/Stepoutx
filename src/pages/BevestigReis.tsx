import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Navbar from '@/components/Navbar';
import Footer from '@/components/Footer';
import type { DeelnemerBevestigingLookup } from '@/types/inschrijving';
import {
  lookupDeelnemerBevestiging,
  acceptBevestigingVoorwaarden,
  registerDeelnemerBetaling,
  calculateDefaultRemainingPaymentDate,
} from '@/services/inschrijvingenService';
import {
  Sparkles,
  CheckCircle2,
  Clock,
  AlertCircle,
  ChevronDown,
  Download,
  ExternalLink,
  ShieldCheck,
  Calendar,
  CreditCard,
  ArrowRight,
  Loader2,
  PartyPopper,
  UserCheck,
} from 'lucide-react';

const MOLLIE_VOORSCHOT_URL = 'https://payment-links.mollie.com/payment/8R6WjZurLR5T4qdUnAwiy';
const MOLLIE_VOLLEDIG_URL = 'https://payment-links.mollie.com/payment/c4a3uBnmZWW8S46UugnJs';
const VOORWAARDEN_PDF_PATH = '/algemene-voorwaarden-stepout.pdf';
const VOORWAARDEN_VERSIE = 'v2026.11 – Algemene Voorwaarden StepOut! Expedition BV';
const STORAGE_KEY = 'plottwist_bevestiging_sessie_v1';

interface StoredSession {
  voornaam: string;
  achternaam: string;
  inschrijvingId: string;
  chosenOption?: 'voorschot' | 'volledig';
}

export default function BevestigReis() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [voornaam, setVoornaam] = useState('');
  const [achternaam, setAchternaam] = useState('');
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [notAssignedMessage, setNotAssignedMessage] = useState(false);

  const [participant, setParticipant] = useState<DeelnemerBevestigingLookup | null>(null);

  // Selectievakje mag NOOIT automatisch aangevinkt zijn bij het openen
  const [voorwaardenChecked, setVoorwaardenChecked] = useState(false);
  const [isSavingVoorwaarden, setIsSavingVoorwaarden] = useState(false);
  const [voorwaardenSavedAt, setVoorwaardenSavedAt] = useState<string | null>(null);
  const [voorwaardenError, setVoorwaardenError] = useState<string | null>(null);

  // Uitklapbaar pijltje voor Optie 1 (voorschot)
  const [showVoorschotInfo, setShowVoorschotInfo] = useState(false);

  // Betalingsflow state
  const [activePaymentOption, setActivePaymentOption] = useState<'voorschot' | 'volledig' | null>(null);
  const [isConfirmingPayment, setIsConfirmingPayment] = useState(false);

  // Live countdown klok
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 30000); // elke 30 seconden verversen
    return () => clearInterval(timer);
  }, []);

  // Controleer bij terugkeer van Mollie (?betaald=1 of ?status=paid) of er een opgeslagen sessie is
  useEffect(() => {
    const isPaidRedirect =
      searchParams.get('betaald') === '1' ||
      searchParams.get('status') === 'paid' ||
      searchParams.get('success') === '1';

    const rawSession = localStorage.getItem(STORAGE_KEY);
    if (!rawSession) return;

    try {
      const session: StoredSession = JSON.parse(rawSession);
      if (session.voornaam && session.achternaam && isPaidRedirect) {
        setVoornaam(session.voornaam);
        setAchternaam(session.achternaam);
        (async () => {
          setIsLookingUp(true);
          const optie = session.chosenOption || 'voorschot';
          const { data } = await registerDeelnemerBetaling(
            session.inschrijvingId,
            session.voornaam,
            session.achternaam,
            optie,
            true
          );
          if (data && data.found) {
            setParticipant(data);
          } else {
            const lookup = await lookupDeelnemerBevestiging(session.voornaam, session.achternaam);
            if (lookup.data?.found) {
              setParticipant(lookup.data);
            }
          }
          setIsLookingUp(false);
          setSearchParams({}, { replace: true });
        })();
      }
    } catch {
      // Ignore corrupt localStorage
    }
  }, [searchParams, setSearchParams]);

  const handleIdentifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanVoornaam = voornaam.trim().replace(/\s+/g, ' ');
    const cleanAchternaam = achternaam.trim().replace(/\s+/g, ' ');

    if (!cleanVoornaam || !cleanAchternaam) {
      setLookupError('Vul zowel je voornaam als je achternaam in.');
      return;
    }

    setIsLookingUp(true);
    setLookupError(null);
    setNotAssignedMessage(false);
    setParticipant(null);
    // Selectievakje mag nooit automatisch aangevinkt zijn
    setVoorwaardenChecked(false);
    setVoorwaardenSavedAt(null);
    setVoorwaardenError(null);
    setActivePaymentOption(null);

    const { data, error } = await lookupDeelnemerBevestiging(cleanVoornaam, cleanAchternaam);
    setIsLookingUp(false);

    if (error) {
      setLookupError('Er ging iets mis bij het controleren van je gegevens. Probeer het opnieuw.');
      return;
    }

    if (!data || !data.found) {
      setNotAssignedMessage(true);
      return;
    }

    setParticipant(data);
  };

  // Bereken resterende tijd tot deadline
  const countdownInfo = useMemo(() => {
    if (!participant?.uiterste_bevestigingsdatum) {
      return {
        expired: false,
        days: 5,
        hours: 0,
        minutes: 0,
        formattedDeadline: '5 december 2026 om 23.59 uur',
      };
    }

    const deadlineDate = new Date(participant.uiterste_bevestigingsdatum);
    const diffMs = deadlineDate.getTime() - nowMs;

    const formattedDeadline = deadlineDate.toLocaleDateString('nl-BE', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    if (diffMs <= 0) {
      return {
        expired: true,
        days: 0,
        hours: 0,
        minutes: 0,
        formattedDeadline,
      };
    }

    const totalMinutes = Math.floor(diffMs / (1000 * 60));
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;

    return {
      expired: false,
      days,
      hours,
      minutes,
      formattedDeadline,
    };
  }, [participant?.uiterste_bevestigingsdatum, nowMs]);

  const isAlreadyPaid =
    participant?.betaling_status === 'Voorschot betaald' ||
    participant?.betaling_status === 'Volledig betaald' ||
    (participant?.betaald_bedrag ?? 0) >= 250;

  const isExpired =
    !isAlreadyPaid &&
    (countdownInfo.expired || participant?.betaling_status === 'Betaaltermijn verstreken');

  // Wanneer deelnemer het vakje van de algemene voorwaarden aanvinkt: onmiddellijk opslaan in database
  const handleToggleVoorwaarden = async (checked: boolean) => {
    setVoorwaardenChecked(checked);
    setVoorwaardenError(null);

    if (!checked || !participant?.id) return;

    setIsSavingVoorwaarden(true);
    const { success, accepted_at, error } = await acceptBevestigingVoorwaarden(
      participant.id,
      voornaam,
      achternaam,
      VOORWAARDEN_VERSIE
    );
    setIsSavingVoorwaarden(false);

    if (!success) {
      setVoorwaardenError(
        error?.message || 'Kon je akkoord niet opslaan. Controleer je verbinding en probeer opnieuw.'
      );
      setVoorwaardenChecked(false);
      return;
    }

    setVoorwaardenSavedAt(accepted_at || new Date().toISOString());
    setParticipant((prev) =>
      prev
        ? {
            ...prev,
            bevestiging_voorwaarden_akkoord: true,
            bevestiging_voorwaarden_datum: accepted_at || new Date().toISOString(),
            bevestiging_voorwaarden_versie: VOORWAARDEN_VERSIE,
            betaling_status:
              prev.betaling_status === 'Voorschot betaald' ||
              prev.betaling_status === 'Volledig betaald'
                ? prev.betaling_status
                : 'Algemene voorwaarden aanvaard',
          }
        : prev
    );
  };

  // Kies betaaloptie in Stap 2 (slaat de keuze meteen op in de database)
  const handleSelectPaymentOption = async (optie: 'voorschot' | 'volledig') => {
    setActivePaymentOption(optie);
    setVoorwaardenError(null);

    if (participant?.id && voorwaardenChecked) {
      await registerDeelnemerBetaling(participant.id, voornaam, achternaam, optie, false);
    }

    setTimeout(() => {
      document.getElementById('bevestig-betaling-balk')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
  };

  // Open de juiste Mollie betaallink voor de gekozen optie
  const handleOpenMollieLink = async () => {
    if (!activePaymentOption) return;

    if (!voorwaardenChecked) {
      setVoorwaardenError(
        'Vink eerst het selectievakje van de algemene voorwaarden aan voordat je doorgaat naar de betaling.'
      );
      const el = document.getElementById('voorwaarden-checkbox-card');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    if (!participant?.id) return;

    // Zorg dat het akkoord zeker opgeslagen is in de database
    if (!voorwaardenSavedAt && !participant.bevestiging_voorwaarden_akkoord) {
      setIsSavingVoorwaarden(true);
      const res = await acceptBevestigingVoorwaarden(
        participant.id,
        voornaam,
        achternaam,
        VOORWAARDEN_VERSIE
      );
      setIsSavingVoorwaarden(false);
      if (!res.success) {
        setVoorwaardenError('Kon het akkoord met de algemene voorwaarden niet registreren.');
        return;
      }
    }

    // Sla sessie op in localStorage en registreer de gekozen optie in de database
    const session: StoredSession = {
      voornaam: voornaam.trim(),
      achternaam: achternaam.trim(),
      inschrijvingId: participant.id,
      chosenOption: activePaymentOption,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));

    await registerDeelnemerBetaling(participant.id, voornaam, achternaam, activePaymentOption, false);

    const paymentUrl =
      activePaymentOption === 'voorschot' ? MOLLIE_VOORSCHOT_URL : MOLLIE_VOLLEDIG_URL;
    window.open(paymentUrl, '_blank', 'noopener,noreferrer');
  };

  // Bevestig afgeronde betaling (gebruikt automatisch de in Stap 2 gekozen optie)
  const handleCompletePaymentConfirmation = async () => {
    if (!activePaymentOption) return;

    if (!voorwaardenChecked) {
      setVoorwaardenError(
        'Vink eerst het selectievakje van de algemene voorwaarden aan voordat je jouw betaling bevestigt.'
      );
      document.getElementById('voorwaarden-checkbox-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!participant?.id) return;

    setIsConfirmingPayment(true);
    const { data, error } = await registerDeelnemerBetaling(
      participant.id,
      voornaam,
      achternaam,
      activePaymentOption,
      true
    );
    setIsConfirmingPayment(false);

    if (error || !data) {
      setVoorwaardenError(
        error?.message || 'Kon de betaling niet bevestigen. Probeer het opnieuw.'
      );
      return;
    }

    setParticipant(data);
  };

  const remainingDueDateText = useMemo(() => {
    if (!participant) return '';
    if (participant.uiterste_resterende_betaaldatum) {
      return participant.uiterste_resterende_betaaldatum;
    }
    return calculateDefaultRemainingPaymentDate(
      participant.expeditie_datum || participant.toegewezen_reis
    );
  }, [participant]);

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <Navbar />

      <main className="flex-1 pt-24 pb-20 md:pt-32 md:pb-28 relative overflow-hidden">
        {/* Decoratieve achtergrond */}
        <div className="absolute top-12 left-[8%] w-48 h-48 bg-lavender/40 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-12 right-[8%] w-56 h-56 bg-mint/40 rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 space-y-8">
          {/* STAP 1: DEELNEMER IDENTIFICEREN */}
          {!participant && (
            <div className="bg-white rounded-3xl p-6 sm:p-8 md:p-10 shadow-soft border border-charcoal/10 animate-fadeIn">
              <div className="text-center mb-8">
                <span className="inline-flex items-center gap-2 px-4 py-1.5 bg-mint rounded-full text-xs sm:text-sm font-semibold text-[#1F4E37] mb-4">
                  <Sparkles className="w-4 h-4" />
                  PLOTTWIST EXPEDITIE BEVESTIGEN
                </span>
                <h1 className="text-3xl md:text-4xl font-display font-bold text-charcoal mb-3">
                  Ik bevestig mijn reis
                </h1>
                <p className="text-sm sm:text-base text-charcoal/70 max-w-xl mx-auto leading-relaxed">
                  Vul hieronder je voornaam en achternaam in waarmee je je hebt ingeschreven om je selectie te bekijken en je deelname definitief te bevestigen.
                </p>
              </div>

              <form onSubmit={handleIdentifySubmit} className="space-y-5 max-w-lg mx-auto">
                <div>
                  <label className="block text-sm font-semibold text-charcoal mb-2">
                    Voornaam *
                  </label>
                  <input
                    type="text"
                    value={voornaam}
                    onChange={(e) => {
                      setVoornaam(e.target.value);
                      setLookupError(null);
                      setNotAssignedMessage(false);
                    }}
                    placeholder="bv. Laura"
                    required
                    className="w-full px-4 py-3.5 bg-gray-50 rounded-2xl border border-charcoal/15 focus:border-purple-accent focus:bg-white focus:ring-2 focus:ring-purple-accent/20 outline-none transition-all text-charcoal"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-charcoal mb-2">
                    Achternaam *
                  </label>
                  <input
                    type="text"
                    value={achternaam}
                    onChange={(e) => {
                      setAchternaam(e.target.value);
                      setLookupError(null);
                      setNotAssignedMessage(false);
                    }}
                    placeholder="bv. Janssens"
                    required
                    className="w-full px-4 py-3.5 bg-gray-50 rounded-2xl border border-charcoal/15 focus:border-purple-accent focus:bg-white focus:ring-2 focus:ring-purple-accent/20 outline-none transition-all text-charcoal"
                  />
                </div>

                {lookupError && (
                  <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-sm text-red-700 flex items-start gap-2.5">
                    <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                    <span>{lookupError}</span>
                  </div>
                )}

                {notAssignedMessage && (
                  <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 space-y-3 animate-fadeIn">
                    <div className="flex items-start gap-3">
                      <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                      <p className="text-sm sm:text-base font-medium leading-relaxed">
                        Je bent momenteel niet ingedeeld in een PlotTwist-expeditie. Denk je dat dit niet klopt? Neem dan contact met ons op.
                      </p>
                    </div>
                    <div className="pl-8 flex flex-wrap items-center gap-3 text-xs sm:text-sm">
                      <a
                        href="mailto:daria@stepoutx.com"
                        className="font-semibold text-purple-accent hover:underline"
                      >
                        daria@stepoutx.com
                      </a>
                      <span className="text-charcoal/30">•</span>
                      <a
                        href="https://www.instagram.com/step_out_x"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-purple-accent hover:underline"
                      >
                        Instagram (@step_out_x)
                      </a>
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isLookingUp}
                  className="w-full flex items-center justify-center gap-2.5 px-8 py-4 bg-charcoal text-white font-display font-bold text-base sm:text-lg rounded-2xl hover:bg-charcoal/90 transition-all shadow-lg hover:shadow-xl disabled:opacity-50"
                >
                  {isLookingUp ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Gegevens controleren...
                    </>
                  ) : (
                    <>
                      Controleer mijn selectie
                      <ArrowRight className="w-5 h-5" />
                    </>
                  )}
                </button>
              </form>
            </div>
          )}

          {/* STAP 2A: SUCCESVOLLE BETALING ("IT'S OFFICIAL! YOU'RE IN!") */}
          {participant && isAlreadyPaid && (
            <div className="bg-white rounded-3xl p-6 sm:p-8 md:p-10 shadow-soft border-2 border-[#1F4E37]/20 space-y-8 animate-fadeIn">
              <div className="text-center space-y-4">
                <div className="w-20 h-20 rounded-3xl bg-mint text-[#1F4E37] flex items-center justify-center mx-auto shadow-md">
                  <PartyPopper className="w-10 h-10" />
                </div>
                <span className="inline-flex items-center gap-2 px-4 py-1.5 bg-mint rounded-full text-xs sm:text-sm font-bold text-[#1F4E37]">
                  <CheckCircle2 className="w-4 h-4" />
                  DEELNAME BEVESTIGD
                </span>
                <h1 className="text-3xl sm:text-4xl md:text-5xl font-display font-bold text-charcoal tracking-tight">
                  IT&apos;S OFFICIAL! YOU&apos;RE IN!
                </h1>
                <p className="text-base sm:text-lg text-charcoal/80 max-w-xl mx-auto leading-relaxed">
                  Jouw deelname aan de PlotTwist-expeditie is officieel bevestigd. Wij kunnen niet wachten om samen met jou op avontuur te vertrekken!
                </p>
              </div>

              {/* Overzicht van de bevestigde gegevens */}
              <div className="bg-mint/35 border border-[#1F4E37]/15 rounded-3xl p-6 sm:p-7 space-y-4">
                <h2 className="text-lg font-display font-bold text-charcoal flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-[#1F4E37]" />
                  Jouw expeditie-overzicht
                </h2>

                <div className="grid sm:grid-cols-2 gap-4 pt-2">
                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Deelnemer
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                      {participant.naam}
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Expeditiedatum
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-[#1F4E37] mt-1">
                      {participant.expeditie_datum || participant.toegewezen_reis}
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Betaald bedrag
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-emerald-700 mt-1">
                      €{(participant.betaald_bedrag ?? 0).toFixed(2).replace('.00', '')} incl. btw
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Eventueel resterend bedrag
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                      {(participant.openstaand_bedrag ?? 0) > 0
                        ? `€${(participant.openstaand_bedrag ?? 0).toFixed(2).replace('.00', '')} incl. btw`
                        : '€0 (Volledig betaald)'}
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10 sm:col-span-2">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Uiterste datum voor de resterende betaling
                    </p>
                    <p className="text-sm sm:text-base font-semibold text-charcoal mt-1">
                      {(participant.openstaand_bedrag ?? 0) > 0
                        ? `${remainingDueDateText} (uiterlijk twee maanden voor aanvang van jouw expeditie)`
                        : 'Niet van toepassing — je hebt het volledige bedrag al in één keer betaald.'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setParticipant(null);
                    setVoornaam('');
                    setAchternaam('');
                  }}
                  className="text-sm font-medium text-charcoal/60 hover:text-charcoal underline"
                >
                  Andere deelnemer controleren
                </button>
                <Link
                  to="/"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-charcoal text-white font-display font-bold text-sm hover:bg-charcoal/90 transition-all"
                >
                  Terug naar de website
                </Link>
              </div>
            </div>
          )}

          {/* STAP 2B: DEADLINE VERSTREKEN */}
          {participant && !isAlreadyPaid && isExpired && (
            <div className="bg-white rounded-3xl p-6 sm:p-8 md:p-10 shadow-soft border-2 border-amber-300 space-y-6 text-center animate-fadeIn">
              <div className="w-16 h-16 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center mx-auto">
                <Clock className="w-8 h-8" />
              </div>

              <div className="space-y-3">
                <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-amber-100 text-amber-900 text-xs font-bold uppercase tracking-wider">
                  Termijn verstreken
                </span>
                <h1 className="text-2xl sm:text-3xl font-display font-bold text-charcoal">
                  Bevestigingstermijn verstreken
                </h1>
                <p className="text-base sm:text-lg text-charcoal/80 max-w-xl mx-auto leading-relaxed font-medium">
                  Jouw bevestigingstermijn is helaas verstreken. Neem contact op met PlotTwist om te bekijken of jouw plaats nog beschikbaar is.
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-gray-50 border border-charcoal/10 max-w-md mx-auto text-sm text-charcoal/75 space-y-1">
                <p>
                  <strong>Deelnemer:</strong> {participant.naam}
                </p>
                <p>
                  <strong>Toegewezen expeditie:</strong>{' '}
                  {participant.expeditie_datum || participant.toegewezen_reis}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-4 pt-2">
                <a
                  href="mailto:daria@stepoutx.com"
                  className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-charcoal text-white font-display font-bold text-sm hover:bg-charcoal/90 transition-all"
                >
                  Contacteer PlotTwist via e-mail
                </a>
                <a
                  href="https://www.instagram.com/step_out_x"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-lavender text-purple-accent font-display font-bold text-sm hover:bg-lavender/80 transition-all"
                >
                  Stuur een DM op Instagram
                </a>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => {
                    setParticipant(null);
                    setVoornaam('');
                    setAchternaam('');
                  }}
                  className="text-xs sm:text-sm text-charcoal/55 hover:text-charcoal underline"
                >
                  Terug naar naam invullen
                </button>
              </div>
            </div>
          )}

          {/* STAP 3: BEVESTIGINGSPAGINA ("YES! JIJ BENT GESELECTEERD!") */}
          {participant && !isAlreadyPaid && !isExpired && (
            <div className="space-y-6 animate-fadeIn">
              {/* Enthousiaste Header Card */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 md:p-10 shadow-soft border border-charcoal/10 space-y-6">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-2 px-4 py-1.5 bg-mint rounded-full text-xs sm:text-sm font-bold text-[#1F4E37]">
                    <Sparkles className="w-4 h-4" />
                    SELECTIE BEVESTIGD
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setParticipant(null);
                      setVoorwaardenChecked(false);
                    }}
                    className="text-xs font-medium text-charcoal/55 hover:text-charcoal underline"
                  >
                    Niet {participant.naam}? Wijzig naam
                  </button>
                </div>

                <div>
                  <h1 className="text-3xl sm:text-4xl md:text-5xl font-display font-bold text-charcoal tracking-tight mb-3">
                    YES! JIJ BENT GESELECTEERD!
                  </h1>
                  <p className="text-base sm:text-lg text-charcoal/80 leading-relaxed">
                    Het avontuur kan bijna beginnen! Om jouw deelname definitief te bevestigen, vragen we je om onderstaande stappen in orde te brengen.
                  </p>
                </div>

                {/* Automatisch getoonde gegevens */}
                <div className="grid sm:grid-cols-3 gap-4 pt-2">
                  <div className="p-4 rounded-2xl bg-lavender/35 border border-purple-accent/15">
                    <p className="text-xs uppercase tracking-wider text-charcoal/60 font-semibold">
                      Voor- en achternaam
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                      {participant.naam}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-mint/45 border border-[#1F4E37]/15">
                    <p className="text-xs uppercase tracking-wider text-[#1F4E37]/80 font-semibold flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5" />
                      Toegewezen expeditie
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-[#1F4E37] mt-1">
                      {participant.expeditie_datum || participant.toegewezen_reis}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-gray-50 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/60 font-semibold">
                      Totale prijs incl. btw
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                      €{(participant.totaal_bedrag ?? 450).toFixed(2).replace('.00', '')} incl. btw
                    </p>
                  </div>
                </div>

                {/* Automatische Countdown */}
                <div className="p-4 sm:p-5 rounded-2xl bg-amber-50/90 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start sm:items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                      <Clock className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-sm sm:text-base font-display font-bold text-amber-950 italic">
                        (Je hebt nog {countdownInfo.days}{' '}
                        {countdownInfo.days === 1 ? 'dag' : 'dagen'} en {countdownInfo.hours} uur om jouw deelname te bevestigen.)
                      </p>
                      <p className="text-xs text-amber-900/75 mt-0.5">
                        Deadline: {countdownInfo.formattedDeadline}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                    <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[58px]">
                      <span className="block text-base font-display font-bold text-charcoal leading-none">
                        {countdownInfo.days}
                      </span>
                      <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                        dagen
                      </span>
                    </div>
                    <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[58px]">
                      <span className="block text-base font-display font-bold text-charcoal leading-none">
                        {countdownInfo.hours}
                      </span>
                      <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                        uur
                      </span>
                    </div>
                    <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[58px]">
                      <span className="block text-base font-display font-bold text-charcoal leading-none">
                        {countdownInfo.minutes}
                      </span>
                      <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                        min
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* STAP 4: ALGEMENE VOORWAARDEN (VERPLICHT VÓÓR BETALING) */}
              <div
                id="voorwaarden-checkbox-card"
                className={`bg-white rounded-3xl p-6 sm:p-8 shadow-soft border-2 transition-all ${
                  voorwaardenChecked
                    ? 'border-emerald-400 bg-emerald-50/15'
                    : voorwaardenError
                      ? 'border-red-400'
                      : 'border-charcoal/10'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-lavender flex items-center justify-center text-purple-accent font-display font-bold text-sm">
                      1
                    </div>
                    <h2 className="text-lg sm:text-xl font-display font-bold text-charcoal">
                      Stap 1: Algemene voorwaarden aanvaarden
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to="/algemene-voorwaarden"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-lavender/60 hover:bg-lavender text-purple-accent text-xs font-semibold transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open voorwaarden
                    </Link>
                    <a
                      href={VOORWAARDEN_PDF_PATH}
                      download
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-charcoal text-xs font-semibold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download PDF
                    </a>
                  </div>
                </div>

                <label className="flex items-start gap-3.5 p-4 rounded-2xl bg-gray-50 hover:bg-lavender/20 border border-charcoal/10 cursor-pointer transition-colors">
                  <input
                    type="checkbox"
                    checked={voorwaardenChecked}
                    disabled={isSavingVoorwaarden}
                    onChange={(e) => handleToggleVoorwaarden(e.target.checked)}
                    className="w-5 h-5 mt-0.5 rounded border-charcoal/30 text-purple-accent focus:ring-purple-accent/20 shrink-0 cursor-pointer"
                  />
                  <span className="text-sm sm:text-base text-charcoal leading-relaxed">
                    Ik heb de{' '}
                    <Link
                      to="/algemene-voorwaarden"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-purple-accent font-semibold hover:underline"
                    >
                      algemene voorwaarden
                    </Link>
                    , inclusief de betalings- en annuleringsvoorwaarden, gelezen en ga hiermee akkoord. *
                  </span>
                </label>

                {isSavingVoorwaarden && (
                  <p className="mt-3 text-xs text-charcoal/60 flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-accent" />
                    Akkoord registreren...
                  </p>
                )}

                {voorwaardenChecked && !isSavingVoorwaarden && (
                  <div className="mt-3 flex items-center gap-2 text-xs sm:text-sm text-emerald-700 font-medium">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>
                      Akkoord geregistreerd op naam van <strong>{participant.naam}</strong> ({VOORWAARDEN_VERSIE}). Je kan nu hieronder je betaaloptie kiezen.
                    </span>
                  </div>
                )}

                {voorwaardenError && (
                  <div className="mt-3 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
                    <span>{voorwaardenError}</span>
                  </div>
                )}
              </div>

              {/* STAP 5: TWEE BETAALOPTIES */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-soft border border-charcoal/10 space-y-6">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-mint flex items-center justify-center text-[#1F4E37] font-display font-bold text-sm">
                    2
                  </div>
                  <div>
                    <h2 className="text-lg sm:text-xl font-display font-bold text-charcoal">
                      Stap 2: Kies jouw betaaloptie
                    </h2>
                    <p className="text-xs sm:text-sm text-charcoal/65">
                      Kies of je nu het voorschot (€250) of meteen het volledige bedrag (€450) betaalt.
                    </p>
                  </div>
                </div>

                <div className="grid md:grid-cols-2 gap-5">
                  {/* OPTIE 1: VOORSCHOT €250 */}
                  <div
                    onClick={() => handleSelectPaymentOption('voorschot')}
                    className={`rounded-3xl border-2 p-6 flex flex-col justify-between gap-5 cursor-pointer transition-all ${
                      activePaymentOption === 'voorschot'
                        ? 'border-purple-accent bg-lavender/45 ring-4 ring-purple-accent/15 shadow-md'
                        : 'border-purple-accent/25 bg-lavender/20 hover:border-purple-accent'
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-accent/15 text-purple-accent text-xs font-bold">
                          OPTIE 1
                        </span>
                        {activePaymentOption === 'voorschot' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-purple-accent text-white text-xs font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Gekozen
                          </span>
                        )}
                      </div>
                      <h3 className="text-xl font-display font-bold text-charcoal">
                        Betaal jouw voorschot
                      </h3>
                      <div className="text-3xl font-display font-bold text-purple-accent">
                        €250 <span className="text-sm font-normal text-charcoal/65">incl. btw</span>
                      </div>
                      <p className="text-sm text-charcoal/80 leading-relaxed">
                        Bevestig jouw plaats door nu het voorschot te betalen.
                      </p>

                      {/* Uitklapbaar pijltje met extra informatie */}
                      <div className="pt-1" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setShowVoorschotInfo((prev) => !prev)}
                          className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-purple-accent hover:underline"
                        >
                          <span>Meer info over het resterende bedrag</span>
                          <ChevronDown
                            className={`w-4 h-4 transition-transform duration-200 ${
                              showVoorschotInfo ? 'rotate-180' : ''
                            }`}
                          />
                        </button>

                        {showVoorschotInfo && (
                          <div className="mt-2.5 p-3.5 rounded-2xl bg-white border border-purple-accent/20 text-xs sm:text-sm text-charcoal/80 leading-relaxed animate-fadeIn">
                            Het resterende bedrag van €200 dient uiterlijk twee maanden voor aanvang van jouw expeditie betaald te worden. Je ontvangt hiervoor tijdig een betalingsherinnering.
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectPaymentOption('voorschot');
                      }}
                      className={`w-full flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl font-display font-bold text-base transition-all ${
                        activePaymentOption === 'voorschot'
                          ? 'bg-purple-accent text-white shadow-md'
                          : 'bg-white text-purple-accent border-2 border-purple-accent/30 hover:bg-purple-accent hover:text-white'
                      }`}
                    >
                      {activePaymentOption === 'voorschot' ? (
                        <>
                          <CheckCircle2 className="w-5 h-5" />
                          Optie 1 gekozen (€250 voorschot)
                        </>
                      ) : (
                        <>
                          Kies voorschot (€250)
                        </>
                      )}
                    </button>
                  </div>

                  {/* OPTIE 2: VOLLEDIG BEDRAG €450 */}
                  <div
                    onClick={() => handleSelectPaymentOption('volledig')}
                    className={`rounded-3xl border-2 p-6 flex flex-col justify-between gap-5 cursor-pointer transition-all ${
                      activePaymentOption === 'volledig'
                        ? 'border-[#1F4E37] bg-mint/60 ring-4 ring-[#1F4E37]/15 shadow-md'
                        : 'border-[#1F4E37]/25 bg-mint/30 hover:border-[#1F4E37]'
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1F4E37] text-mint text-xs font-bold">
                          OPTIE 2 • ALLES IN 1 KEER
                        </span>
                        {activePaymentOption === 'volledig' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#1F4E37] text-white text-xs font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Gekozen
                          </span>
                        )}
                      </div>
                      <h3 className="text-xl font-display font-bold text-charcoal">
                        Betaal onmiddellijk het volledige bedrag
                      </h3>
                      <div className="text-3xl font-display font-bold text-[#1F4E37]">
                        €450 <span className="text-sm font-normal text-charcoal/65">incl. btw</span>
                      </div>
                      <p className="text-sm text-charcoal/80 leading-relaxed">
                        Betaal jouw volledige expeditie in een keer en je hoeft later niets meer te betalen.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectPaymentOption('volledig');
                      }}
                      className={`w-full flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl font-display font-bold text-base transition-all ${
                        activePaymentOption === 'volledig'
                          ? 'bg-[#1F4E37] text-white shadow-md'
                          : 'bg-white text-[#1F4E37] border-2 border-[#1F4E37]/30 hover:bg-[#1F4E37] hover:text-white'
                      }`}
                    >
                      {activePaymentOption === 'volledig' ? (
                        <>
                          <CheckCircle2 className="w-5 h-5" />
                          Optie 2 gekozen (€450 volledig)
                        </>
                      ) : (
                        <>
                          Kies volledig bedrag (€450)
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* BALK ZODRA EEN BETAALOPTIE GEKOZEN IS: MAAK MIJN BETALING IN ORDE + BEVESTIG */}
              {activePaymentOption && (
                <div
                  id="bevestig-betaling-balk"
                  className="bg-white rounded-3xl p-6 sm:p-8 shadow-soft border-2 border-[#1F4E37] space-y-6 animate-fadeIn"
                >
                  {/* 1. Balk met de juiste Mollie-link op basis van de gekozen optie */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-bold uppercase tracking-wider text-[#1F4E37]">
                        Gekozen optie:{' '}
                        {activePaymentOption === 'voorschot'
                          ? 'Optie 1 – Voorschot (€250 incl. btw)'
                          : 'Optie 2 – Volledig bedrag (€450 incl. btw)'}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleOpenMollieLink}
                      className={`w-full flex items-center justify-center gap-3 px-8 py-4 rounded-2xl font-display font-bold text-base sm:text-lg transition-all shadow-lg ${
                        voorwaardenChecked
                          ? 'bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white hover:shadow-xl cursor-pointer'
                          : 'bg-gray-200 text-charcoal/50 cursor-not-allowed'
                      }`}
                    >
                      <CreditCard className="w-5 h-5" />
                      <span>
                        Maak mijn betaling in orde (
                        {activePaymentOption === 'voorschot' ? '€250' : '€450'})
                      </span>
                      <ExternalLink className="w-5 h-5" />
                    </button>
                  </div>

                  {/* 2. Daaronder: Vergeet niet je betaling te bevestigen + 1 enkele bevestigingsknop */}
                  <div className="pt-5 border-t border-charcoal/10 space-y-4">
                    <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 flex items-center gap-3">
                      <AlertCircle className="w-5 h-5 text-amber-700 shrink-0" />
                      <p className="text-sm sm:text-base font-bold">
                        Vergeet niet hieronder je betaling te bevestigen na betaling!
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={isConfirmingPayment}
                      onClick={handleCompletePaymentConfirmation}
                      className={`w-full flex items-center justify-center gap-2.5 px-8 py-4 rounded-2xl font-display font-bold text-base sm:text-lg transition-all shadow-md disabled:opacity-50 ${
                        voorwaardenChecked
                          ? 'bg-purple-accent hover:bg-purple-accent/90 text-white hover:shadow-lg cursor-pointer'
                          : 'bg-gray-200 text-charcoal/50 cursor-not-allowed'
                      }`}
                    >
                      {isConfirmingPayment ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Betaling bevestigen...
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-5 h-5" />
                          <span>Ik bevestig mijn betaling</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      <Footer />
    </div>
  );
}
