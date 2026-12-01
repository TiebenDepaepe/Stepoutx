import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Navbar from '@/components/Navbar';
import Footer from '@/components/Footer';
import type { DeelnemerBevestigingLookup } from '@/types/inschrijving';
import {
  lookupDeelnemerBevestiging,
  submitReisBeslissing,
  registerDeelnemerBetaling,
  calculateDefaultRemainingPaymentDate,
  isFebruariExpeditie,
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
  Info,
  XCircle,
} from 'lucide-react';

// Definitieve Mollie betaallinks
const MOLLIE_VOORSCHOT_URL = 'https://payment-links.mollie.com/payment/D72Ff3S8EehXCCsEfkfQP';
const MOLLIE_VOLLEDIG_URL = 'https://payment-links.mollie.com/payment/4TWbUBUhZmSML3N6kvy75';
const VOORWAARDEN_PDF_PATH = '/algemene-voorwaarden-stepout.pdf';
const VOORWAARDEN_VERSIE = 'v2026.11 – Algemene Voorwaarden StepOut! Expedition BV';
const DEFAULT_CONFIRM_DEADLINE_ISO = '2026-12-02T21:00:00+01:00';
export const BEVESTIGING_STORAGE_KEY = 'plottwist_bevestiging_sessie_v1';
const PENDING_MAX_AGE_MS = 2 * 60 * 60 * 1000; // 2 uur

export interface StoredBevestigingSession {
  voornaam: string;
  achternaam: string;
  email?: string;
  inschrijvingId: string;
  chosenOption: 'voorschot' | 'volledig';
  pendingPayment: boolean;
  startedAt: number;
}

function isBrowserBackForwardNavigation(): boolean {
  try {
    const entries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (entries && entries.length > 0) {
      return entries[0].type === 'back_forward';
    }
  } catch {
    // Ignore unsupported browsers
  }
  return false;
}

export default function BevestigReis() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [voornaam, setVoornaam] = useState('');
  const [achternaam, setAchternaam] = useState('');
  const [email, setEmail] = useState('');
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [notAssignedMessage, setNotAssignedMessage] = useState<false | 'not_assigned' | 'email_mismatch'>(false);

  const [participant, setParticipant] = useState<DeelnemerBevestigingLookup | null>(null);

  // Stap 1 (Bevestigen of Annuleren binnen 24 uur — nog zonder betaling)
  const [decisionChoice, setDecisionChoice] = useState<'bevestig' | 'annuleer' | null>(null);
  const [prijsChecked, setPrijsChecked] = useState(false);
  const [showPrijsInfo, setShowPrijsInfo] = useState(false);
  // Selectievakje mag NOOIT automatisch aangevinkt zijn bij het openen
  const [voorwaardenChecked, setVoorwaardenChecked] = useState(false);
  const [isSubmittingDecision, setIsSubmittingDecision] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  // Uitklapbaar pijltje voor Optie 1 (voorschot) op het betaalscherm
  const [showVoorschotInfo, setShowVoorschotInfo] = useState(false);

  // Betalingsflow state (Stap 2)
  const [redirectingOption, setRedirectingOption] = useState<'voorschot' | 'volledig' | null>(null);
  const [isAutoConfirming, setIsAutoConfirming] = useState(false);
  const [returnedWithoutPaymentNotice, setReturnedWithoutPaymentNotice] = useState(false);

  // Live countdown klok (elke seconde voor nauwkeurige 24-uur timer)
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Reset laadknop als bezoeker via de browser-terugknop (bfcache) terugkeert zonder te betalen
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setRedirectingOption(null);
        setReturnedWithoutPaymentNotice(true);
        try {
          const raw = localStorage.getItem(BEVESTIGING_STORAGE_KEY);
          if (raw) {
            const session: StoredBevestigingSession = JSON.parse(raw);
            localStorage.setItem(
              BEVESTIGING_STORAGE_KEY,
              JSON.stringify({ ...session, pendingPayment: false })
            );
          }
        } catch {
          // Ignore
        }
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  // Automatische afhandeling wanneer Mollie terugstuurt naar de website
  useEffect(() => {
    const rawSession = localStorage.getItem(BEVESTIGING_STORAGE_KEY);
    if (!rawSession) return;

    try {
      const session: StoredBevestigingSession = JSON.parse(rawSession);
      const isFresh =
        typeof session.startedAt === 'number' &&
        Date.now() - session.startedAt < PENDING_MAX_AGE_MS;

      const hasPaidQueryParam =
        searchParams.get('betaald') === '1' ||
        searchParams.get('status') === 'paid' ||
        searchParams.get('success') === '1';

      if (!session.voornaam || !session.achternaam || !session.inschrijvingId) return;

      // Als de deelnemer net via Mollie terugkeert (pendingPayment=true en geen browser 'terug'-knop)
      if ((session.pendingPayment && isFresh) || hasPaidQueryParam) {
        const isBackForward = !hasPaidQueryParam && isBrowserBackForwardNavigation();

        setVoornaam(session.voornaam);
        setAchternaam(session.achternaam);
        if (session.email) setEmail(session.email);

        if (isBackForward) {
          // Deelnemer klikte op browser-terugknop: herstel het betaalscherm zonder al als betaald te markeren
          localStorage.setItem(
            BEVESTIGING_STORAGE_KEY,
            JSON.stringify({ ...session, pendingPayment: false })
          );
          (async () => {
            setIsLookingUp(true);
            const lookup = await lookupDeelnemerBevestiging(session.voornaam, session.achternaam);
            if (lookup.data?.found) {
              setParticipant(lookup.data);
              setReturnedWithoutPaymentNotice(true);
            }
            setIsLookingUp(false);
          })();
          return;
        }

        // Mollie heeft teruggestuurd -> betaling is in orde -> automatisch bevestigen in database!
        (async () => {
          setIsAutoConfirming(true);
          setIsLookingUp(true);
          const optie = session.chosenOption || 'voorschot';
          const { data } = await registerDeelnemerBetaling(
            session.inschrijvingId,
            session.voornaam,
            session.achternaam,
            optie,
            true
          );

          localStorage.removeItem(BEVESTIGING_STORAGE_KEY);

          if (data && data.found) {
            setParticipant(data);
          } else {
            const lookup = await lookupDeelnemerBevestiging(session.voornaam, session.achternaam);
            if (lookup.data?.found) {
              setParticipant(lookup.data);
            }
          }

          setIsAutoConfirming(false);
          setIsLookingUp(false);
          if (hasPaidQueryParam) {
            setSearchParams({}, { replace: true });
          }
        })();
      }
    } catch {
      localStorage.removeItem(BEVESTIGING_STORAGE_KEY);
    }
  }, [searchParams, setSearchParams]);

  const handleIdentifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanVoornaam = voornaam.trim().replace(/\s+/g, ' ');
    const cleanAchternaam = achternaam.trim().replace(/\s+/g, ' ');
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanVoornaam || !cleanAchternaam || !cleanEmail) {
      setLookupError('Vul zowel je voornaam, achternaam als je e-mailadres in.');
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setLookupError('Vul een geldig e-mailadres in.');
      return;
    }

    setIsLookingUp(true);
    setLookupError(null);
    setNotAssignedMessage(false);
    setParticipant(null);
    // Selectievakjes mogen nooit automatisch aangevinkt zijn
    setDecisionChoice(null);
    setPrijsChecked(false);
    setVoorwaardenChecked(false);
    setDecisionError(null);
    setRedirectingOption(null);
    setReturnedWithoutPaymentNotice(false);

    const { data, error } = await lookupDeelnemerBevestiging(
      cleanVoornaam,
      cleanAchternaam,
      cleanEmail
    );
    setIsLookingUp(false);

    if (error) {
      setLookupError('Er ging iets mis bij het controleren van je gegevens. Probeer het opnieuw.');
      return;
    }

    if (!data || !data.found) {
      setNotAssignedMessage(data?.reason === 'email_mismatch' ? 'email_mismatch' : 'not_assigned');
      return;
    }

    setParticipant(data);
  };

  // Bereken live aftelklok tot de bevestigingsdeadline (standaard 2 december 2026 om 21:00 uur)
  const countdownInfo = useMemo(() => {
    const deadlineIso = participant?.uiterste_bevestigingsdatum || DEFAULT_CONFIRM_DEADLINE_ISO;
    const deadlineDate = new Date(deadlineIso);

    const formattedDeadline = deadlineDate.toLocaleDateString('nl-BE', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const rawDiffMs = deadlineDate.getTime() - nowMs;
    if (rawDiffMs <= 0) {
      return {
        expired: true,
        days: 0,
        hours: 0,
        totalHours: 0,
        minutes: 0,
        seconds: 0,
        formattedDeadline,
      };
    }

    const totalSeconds = Math.floor(rawDiffMs / 1000);
    const days = Math.floor(totalSeconds / (60 * 60 * 24));
    const hours = Math.floor((totalSeconds % (60 * 60 * 24)) / 3600);
    const totalHours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    return {
      expired: false,
      days,
      hours,
      totalHours,
      minutes,
      seconds,
      formattedDeadline,
    };
  }, [participant?.uiterste_bevestigingsdatum, nowMs]);

  const isAlreadyPaid =
    participant?.betaling_status === 'Voorschot betaald' ||
    participant?.betaling_status === 'Volledig betaald' ||
    (participant?.betaald_bedrag ?? 0) >= 250;

  const isCancelled =
    !isAlreadyPaid &&
    (participant?.geannuleerd === true || participant?.betaling_status === 'Geannuleerd');

  const isConfirmedAwaitingPayment =
    !isAlreadyPaid &&
    !isCancelled &&
    (participant?.reis_bevestigd === true ||
      participant?.betaling_status === 'Bevestigd (nog niet betaald)');

  const isExpired =
    !isAlreadyPaid &&
    !isCancelled &&
    !isConfirmedAwaitingPayment &&
    (countdownInfo.expired || participant?.betaling_status === 'Betaaltermijn verstreken');

  // Stap 1 verzenden: Bevestig reis (zonder betaling) of Annuleer reis & inschrijving
  const handleSubmitDecision = async () => {
    if (!participant?.id) return;

    if (!decisionChoice) {
      setDecisionError('Duid eerst aan of je jouw reis wilt bevestigen of annuleren.');
      return;
    }

    if (decisionChoice === 'bevestig') {
      if (!prijsChecked) {
        setDecisionError('Vink eerst aan dat je de betaling van €450 bevestigt.');
        return;
      }
      if (!voorwaardenChecked) {
        setDecisionError(
          'Vink eerst het selectievakje van de algemene voorwaarden aan om verder te gaan.'
        );
        return;
      }
    }

    setIsSubmittingDecision(true);
    setDecisionError(null);

    const { data, error } = await submitReisBeslissing(
      participant.id,
      voornaam,
      achternaam,
      decisionChoice,
      prijsChecked,
      voorwaardenChecked,
      VOORWAARDEN_VERSIE
    );

    setIsSubmittingDecision(false);

    if (error || !data) {
      setDecisionError(
        error?.message || 'Er ging iets mis bij het opslaan van je keuze. Probeer het opnieuw.'
      );
      return;
    }

    setParticipant(data);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Stap 2: Zodra deelnemer een betaaloptie kiest -> sla keuze op en stuur automatisch door naar Mollie
  const handlePayWithMollie = async (optie: 'voorschot' | 'volledig') => {
    if (!participant?.id) return;

    setRedirectingOption(optie);
    setDecisionError(null);

    // Sla sessie op in localStorage zodat we bij terugkeer van Mollie automatisch bevestigen
    const session: StoredBevestigingSession = {
      voornaam: voornaam.trim(),
      achternaam: achternaam.trim(),
      email: email.trim().toLowerCase(),
      inschrijvingId: participant.id,
      chosenOption: optie,
      pendingPayment: true,
      startedAt: Date.now(),
    };
    localStorage.setItem(BEVESTIGING_STORAGE_KEY, JSON.stringify(session));

    // Registreer de gekozen betaaloptie alvast in de database
    await registerDeelnemerBetaling(participant.id, voornaam, achternaam, optie, false);

    // Stuur automatisch door naar de juiste Mollie betaallink (in hetzelfde venster zodat Mollie terugstuurt)
    const paymentUrl = optie === 'voorschot' ? MOLLIE_VOORSCHOT_URL : MOLLIE_VOLLEDIG_URL;
    window.location.href = paymentUrl;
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

  const expeditieLabel = participant?.expeditie_datum || participant?.toegewezen_reis || '';
  const totaalBedragLabel = (participant?.totaal_bedrag ?? 450).toFixed(2).replace('.00', '');
  const isFebTrip = isFebruariExpeditie(expeditieLabel);
  const remainingTermText = isFebTrip ? 'één maand' : 'twee maanden';

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <Navbar />

      <main className="flex-1 pt-24 pb-20 md:pt-32 md:pb-28 relative overflow-hidden">
        {/* Decoratieve achtergrond */}
        <div className="absolute top-12 left-[8%] w-48 h-48 bg-lavender/40 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-12 right-[8%] w-56 h-56 bg-mint/40 rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 space-y-8">
          {/* LAADSCHERM BIJ AUTOMATISCHE BEVESTIGING NA TERUGKEER VAN MOLLIE */}
          {isAutoConfirming && (
            <div className="bg-white rounded-3xl p-8 sm:p-12 shadow-soft border-2 border-[#1F4E37]/20 text-center space-y-4 animate-fadeIn">
              <Loader2 className="w-10 h-10 text-[#1F4E37] animate-spin mx-auto" />
              <h2 className="text-2xl font-display font-bold text-charcoal">
                Betaling ontvangen! We maken je bevestiging in orde...
              </h2>
              <p className="text-sm sm:text-base text-charcoal/70">
                Een momentje geduld, jouw deelname wordt automatisch bevestigd.
              </p>
            </div>
          )}

          {/* STAP 0: DEELNEMER IDENTIFICEREN */}
          {!isAutoConfirming && !participant && (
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
                  Vul hieronder je voornaam, achternaam en het e-mailadres in waarmee je je hebt ingeschreven om je selectie te bekijken en je deelname te bevestigen.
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

                <div>
                  <label className="block text-sm font-semibold text-charcoal mb-2">
                    E-mailadres *
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setLookupError(null);
                      setNotAssignedMessage(false);
                    }}
                    placeholder="bv. laura@voorbeeld.be"
                    required
                    className="w-full px-4 py-3.5 bg-gray-50 rounded-2xl border border-charcoal/15 focus:border-purple-accent focus:bg-white focus:ring-2 focus:ring-purple-accent/20 outline-none transition-all text-charcoal"
                  />
                  <p className="mt-1.5 text-xs text-charcoal/55">
                    Gebruik hetzelfde e-mailadres waarmee je je hebt ingeschreven.
                  </p>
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
                        {notAssignedMessage === 'email_mismatch'
                          ? 'Dit e-mailadres komt niet overeen met het e-mailadres waarmee je je hebt ingeschreven. Controleer of je het juiste e-mailadres hebt ingevuld of neem contact met ons op.'
                          : 'Je bent momenteel niet ingedeeld in een PlotTwist-expeditie. Denk je dat dit niet klopt? Neem dan contact met ons op.'}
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

          {/* SCHERM A: SUCCESVOLLE BETALING ("IT'S OFFICIAL! YOU'RE IN!") */}
          {!isAutoConfirming && participant && isAlreadyPaid && (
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
                      {expeditieLabel}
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
                        ? `${remainingDueDateText} (uiterlijk ${remainingTermText} voor aanvang van jouw expeditie)`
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

          {/* SCHERM B: GEANNULEERD */}
          {!isAutoConfirming && participant && isCancelled && (
            <div className="bg-white rounded-3xl p-6 sm:p-8 md:p-10 shadow-soft border-2 border-red-200 space-y-6 text-center animate-fadeIn">
              <div className="w-16 h-16 rounded-2xl bg-red-100 text-red-700 flex items-center justify-center mx-auto">
                <XCircle className="w-8 h-8" />
              </div>

              <div className="space-y-3">
                <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-red-100 text-red-800 text-xs font-bold uppercase tracking-wider">
                  Inschrijving geannuleerd
                </span>
                <h1 className="text-2xl sm:text-3xl font-display font-bold text-charcoal">
                  Jouw reis en inschrijving zijn geannuleerd
                </h1>
                <p className="text-base text-charcoal/75 max-w-xl mx-auto leading-relaxed">
                  Jammer dat je niet mee kan op <strong>{expeditieLabel}</strong>! We hebben je annulatie geregistreerd zodat jouw plekje naar iemand op de wachtlijst kan gaan.
                </p>
              </div>

              <p className="text-xs sm:text-sm text-charcoal/60">
                Heb je dit per ongeluk aangeklikt? Neem dan snel contact op via{' '}
                <a href="mailto:daria@stepoutx.com" className="text-purple-accent font-semibold hover:underline">
                  daria@stepoutx.com
                </a>{' '}
                of{' '}
                <a
                  href="https://www.instagram.com/step_out_x"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-purple-accent font-semibold hover:underline"
                >
                  Instagram (@step_out_x)
                </a>
                .
              </p>

              <div className="pt-2">
                <Link
                  to="/"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-charcoal text-white font-display font-bold text-sm hover:bg-charcoal/90 transition-all"
                >
                  Terug naar de website
                </Link>
              </div>
            </div>
          )}

          {/* SCHERM C: 24-UUR BEVESTIGINGSTERMIJN VERSTREKEN */}
          {!isAutoConfirming && participant && isExpired && (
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
                  <strong>Toegewezen expeditie:</strong> {expeditieLabel}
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

          {/* SCHERM 1: BEVESTIGEN OF ANNULEREN BINNEN 24 UUR (ZONDER BETALING) */}
          {!isAutoConfirming &&
            participant &&
            !isAlreadyPaid &&
            !isCancelled &&
            !isExpired &&
            !isConfirmedAwaitingPayment && (
              <div className="space-y-6 animate-fadeIn">
                {/* Enthousiaste Header + Gegevens + 24-uur aftelklok */}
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
                        setDecisionChoice(null);
                        setPrijsChecked(false);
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
                      Het avontuur kan bijna beginnen! Bevestig hieronder jouw deelname vóór de deadline (nog zonder meteen te moeten betalen).
                    </p>
                  </div>

                  {/* Automatisch getoonde gegevens */}
                  <div className="grid sm:grid-cols-3 gap-4 pt-1">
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
                        {expeditieLabel}
                      </p>
                    </div>

                    <div className="p-4 rounded-2xl bg-gray-50 border border-charcoal/10">
                      <p className="text-xs uppercase tracking-wider text-charcoal/60 font-semibold">
                        Totale prijs incl. btw
                      </p>
                      <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                        €{totaalBedragLabel} incl. btw
                      </p>
                    </div>
                  </div>

                  {/* Live aftelklok tot 2 december 21:00 uur */}
                  <div className="p-4 sm:p-5 rounded-2xl bg-amber-50/90 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start sm:items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                        <Clock className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-sm sm:text-base font-display font-bold text-amber-950 italic">
                          {countdownInfo.days > 0
                            ? `(Je hebt nog ${countdownInfo.days} ${countdownInfo.days === 1 ? 'dag' : 'dagen'} en ${countdownInfo.hours} uur om jouw deelname te bevestigen.)`
                            : `(Je hebt nog ${countdownInfo.totalHours} uur en ${countdownInfo.minutes} minuten om jouw deelname te bevestigen.)`}
                        </p>
                        <p className="text-xs text-amber-900/75 mt-0.5">
                          Deadline bevestiging: {countdownInfo.formattedDeadline}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                      <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[58px]">
                        <span className="block text-base font-display font-bold text-charcoal leading-none">
                          {String(countdownInfo.totalHours).padStart(2, '0')}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                          uur
                        </span>
                      </div>
                      <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[58px]">
                        <span className="block text-base font-display font-bold text-charcoal leading-none">
                          {String(countdownInfo.minutes).padStart(2, '0')}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                          min
                        </span>
                      </div>
                      <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[58px]">
                        <span className="block text-base font-display font-bold text-charcoal leading-none">
                          {String(countdownInfo.seconds).padStart(2, '0')}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                          sec
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* STAP 1: KEUZE BEVESTIGEN OF ANNULEREN + BOLLETJES */}
                <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-soft border border-charcoal/10 space-y-6">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-lavender flex items-center justify-center text-purple-accent font-display font-bold text-sm">
                      1
                    </div>
                    <div>
                      <h2 className="text-lg sm:text-xl font-display font-bold text-charcoal">
                        Stap 1: Bevestig of annuleer jouw plaats
                      </h2>
                      <p className="text-xs sm:text-sm text-charcoal/65">
                        Duid hieronder jouw keuze aan binnen 24 uur. Na bevestiging kan je meteen of uiterlijk voor 5 december betalen.
                      </p>
                    </div>
                  </div>

                  {/* Keuze-opties: Bevestigen of Annuleren */}
                  <div className="space-y-3">
                    <label
                      className={`flex items-start gap-3.5 p-5 rounded-2xl border-2 cursor-pointer transition-all ${
                        decisionChoice === 'bevestig'
                          ? 'border-[#1F4E37] bg-mint/45 ring-4 ring-[#1F4E37]/10'
                          : 'border-charcoal/15 bg-gray-50 hover:border-[#1F4E37]/50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="reisBeslissing"
                        checked={decisionChoice === 'bevestig'}
                        onChange={() => {
                          setDecisionChoice('bevestig');
                          setDecisionError(null);
                        }}
                        className="w-5 h-5 mt-0.5 text-[#1F4E37] focus:ring-[#1F4E37]/20 shrink-0 cursor-pointer"
                      />
                      <div>
                        <span className="block text-base sm:text-lg font-display font-bold text-charcoal">
                          Ik bevestig mijn reis op {expeditieLabel}
                        </span>
                        <span className="block text-xs sm:text-sm text-charcoal/70 mt-0.5">
                          Yes! Ik wil mijn plekje vastleggen en ga daarna door naar het betalingsscherm.
                        </span>
                      </div>
                    </label>

                    <label
                      className={`flex items-start gap-3.5 p-5 rounded-2xl border-2 cursor-pointer transition-all ${
                        decisionChoice === 'annuleer'
                          ? 'border-red-400 bg-red-50/70 ring-4 ring-red-200/50'
                          : 'border-charcoal/15 bg-gray-50 hover:border-red-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="reisBeslissing"
                        checked={decisionChoice === 'annuleer'}
                        onChange={() => {
                          setDecisionChoice('annuleer');
                          setDecisionError(null);
                        }}
                        className="w-5 h-5 mt-0.5 text-red-600 focus:ring-red-200 shrink-0 cursor-pointer"
                      />
                      <div>
                        <span className="block text-base sm:text-lg font-display font-bold text-charcoal">
                          Ik annuleer mijn reis en mijn inschrijving
                        </span>
                        <span className="block text-xs sm:text-sm text-charcoal/70 mt-0.5">
                          Ik kan helaas niet mee en geef mijn plaats opnieuw vrij.
                        </span>
                      </div>
                    </label>
                  </div>

                  {/* EXTRA VERPLICHTE BOLLETJES WANNEER 'IK BEVESTIG MIJN REIS' IS AANGEDUID */}
                  {decisionChoice === 'bevestig' && (
                    <div className="space-y-4 pt-3 border-t border-charcoal/10 animate-fadeIn">
                      {/* Bolletje 1: Ik bevestig mijn betaling van €450 inclusief btw + info */}
                      <div
                        className={`p-4 sm:p-5 rounded-2xl border-2 transition-all ${
                          prijsChecked
                            ? 'border-emerald-400 bg-emerald-50/30'
                            : 'border-charcoal/10 bg-gray-50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <label className="flex items-start gap-3.5 cursor-pointer flex-1">
                            <input
                              type="checkbox"
                              checked={prijsChecked}
                              onChange={(e) => {
                                setPrijsChecked(e.target.checked);
                                setDecisionError(null);
                              }}
                              className="w-5 h-5 mt-0.5 rounded-full border-charcoal/30 text-[#1F4E37] focus:ring-[#1F4E37]/20 shrink-0 cursor-pointer"
                            />
                            <span className="text-sm sm:text-base font-semibold text-charcoal leading-relaxed">
                              Ik bevestig mijn betaling van €{totaalBedragLabel} inclusief btw *
                            </span>
                          </label>

                          <button
                            type="button"
                            onClick={() => setShowPrijsInfo((prev) => !prev)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-purple-accent/25 text-xs font-semibold text-purple-accent hover:bg-lavender/40 transition-colors shrink-0"
                            title="Meer info over betaaldeadline"
                          >
                            <Info className="w-3.5 h-3.5" />
                            <span>Info</span>
                            <ChevronDown
                              className={`w-3.5 h-3.5 transition-transform duration-200 ${
                                showPrijsInfo ? 'rotate-180' : ''
                              }`}
                            />
                          </button>
                        </div>

                        {showPrijsInfo && (
                          <div className="mt-3 ml-8 p-3 rounded-xl bg-white border border-purple-accent/20 text-xs sm:text-sm text-charcoal/85 font-medium animate-fadeIn">
                            Het voorschot van €250 moet betaald worden voor 5 december.
                          </div>
                        )}
                      </div>

                      {/* Bolletje 2: Algemene voorwaarden & privacyverklaring */}
                      <div
                        id="voorwaarden-checkbox-card"
                        className={`p-4 sm:p-5 rounded-2xl border-2 transition-all space-y-3 ${
                          voorwaardenChecked
                            ? 'border-emerald-400 bg-emerald-50/30'
                            : 'border-charcoal/10 bg-gray-50'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-bold uppercase tracking-wider text-charcoal/60 flex items-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 text-purple-accent" />
                            Algemene voorwaarden &amp; privacyverklaring
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              to="/algemene-voorwaarden"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-lavender/60 hover:bg-lavender text-purple-accent text-xs font-semibold transition-colors"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Open voorwaarden
                            </Link>
                            <Link
                              to="/privacybeleid"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-lavender/40 hover:bg-lavender text-purple-accent text-xs font-semibold transition-colors"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Privacyverklaring
                            </Link>
                            <a
                              href={VOORWAARDEN_PDF_PATH}
                              download
                              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-white border border-charcoal/15 hover:bg-gray-100 text-charcoal text-xs font-semibold transition-colors"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Download PDF
                            </a>
                          </div>
                        </div>

                        <label className="flex items-start gap-3.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={voorwaardenChecked}
                            onChange={(e) => {
                              setVoorwaardenChecked(e.target.checked);
                              setDecisionError(null);
                            }}
                            className="w-5 h-5 mt-0.5 rounded border-charcoal/30 text-purple-accent focus:ring-purple-accent/20 shrink-0 cursor-pointer"
                          />
                          <span className="text-sm sm:text-base text-charcoal leading-relaxed">
                            Ik ga akkoord met de{' '}
                            <Link
                              to="/algemene-voorwaarden"
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-purple-accent font-semibold hover:underline"
                            >
                              algemene voorwaarden
                            </Link>{' '}
                            en heb kennisgenomen van de{' '}
                            <Link
                              to="/privacybeleid"
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-purple-accent font-semibold hover:underline"
                            >
                              privacyverklaring
                            </Link>
                            . *
                          </span>
                        </label>
                      </div>
                    </div>
                  )}

                  {decisionError && (
                    <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
                      <span>{decisionError}</span>
                    </div>
                  )}

                  {/* Actieknop onderaan Stap 1 */}
                  {decisionChoice === 'bevestig' && (
                    <button
                      type="button"
                      disabled={isSubmittingDecision}
                      onClick={handleSubmitDecision}
                      className={`w-full flex items-center justify-center gap-2.5 px-8 py-4 rounded-2xl font-display font-bold text-base sm:text-lg transition-all shadow-lg disabled:opacity-60 ${
                        prijsChecked && voorwaardenChecked
                          ? 'bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white hover:shadow-xl cursor-pointer'
                          : 'bg-gray-200 text-charcoal/50 cursor-not-allowed'
                      }`}
                    >
                      {isSubmittingDecision ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Bevestiging opslaan...
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-5 h-5" />
                          <span>Bevestig mijn reis &amp; ga naar betaling</span>
                          <ArrowRight className="w-5 h-5" />
                        </>
                      )}
                    </button>
                  )}

                  {decisionChoice === 'annuleer' && (
                    <button
                      type="button"
                      disabled={isSubmittingDecision}
                      onClick={handleSubmitDecision}
                      className="w-full flex items-center justify-center gap-2.5 px-8 py-4 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-display font-bold text-base sm:text-lg transition-all shadow-md disabled:opacity-60"
                    >
                      {isSubmittingDecision ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Annulatie verwerken...
                        </>
                      ) : (
                        <>
                          <XCircle className="w-5 h-5" />
                          <span>Bevestig annulatie van mijn reis en inschrijving</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}

          {/* SCHERM 2: BETALINGSSCHERM (NA BEVESTIGING, NOG NIET BETAALD) */}
          {!isAutoConfirming && participant && isConfirmedAwaitingPayment && (
            <div className="space-y-6 animate-fadeIn">
              {/* Enthousiaste Header met de exacte tekst van Daria */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 md:p-10 shadow-soft border-2 border-[#1F4E37]/20 space-y-6">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-2 px-4 py-1.5 bg-mint rounded-full text-xs sm:text-sm font-bold text-[#1F4E37]">
                    <CheckCircle2 className="w-4 h-4" />
                    REIS BEVESTIGD • NOG TE BETALEN
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setParticipant(null);
                    }}
                    className="text-xs font-medium text-charcoal/55 hover:text-charcoal underline"
                  >
                    Niet {participant.naam}? Wijzig naam
                  </button>
                </div>

                <div className="space-y-3">
                  <h1 className="text-2xl sm:text-3xl md:text-4xl font-display font-bold text-charcoal leading-tight">
                    Yes! De eerste stap naar jouw PlotTwist-avontuur is gezet. Rond je betaling af en maak je klaar voor onvergetelijke herinneringen met zeven onbekenden!
                  </h1>
                </div>

                {/* Overzichtskaartjes */}
                <div className="grid sm:grid-cols-3 gap-4 pt-1">
                  <div className="p-4 rounded-2xl bg-lavender/35 border border-purple-accent/15">
                    <p className="text-xs uppercase tracking-wider text-charcoal/60 font-semibold">
                      Deelnemer
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                      {participant.naam}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-mint/45 border border-[#1F4E37]/15">
                    <p className="text-xs uppercase tracking-wider text-[#1F4E37]/80 font-semibold flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5" />
                      Bevestigde expeditie
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-[#1F4E37] mt-1">
                      {expeditieLabel}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200">
                    <p className="text-xs uppercase tracking-wider text-amber-900/75 font-semibold flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      Voorschot betalen voor
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-amber-950 mt-1">
                      5 december 2026
                    </p>
                  </div>
                </div>
              </div>

              {/* BETAALOPTIES (DIRECT NAAR MOLLIE) */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-soft border border-charcoal/10 space-y-6">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-mint flex items-center justify-center text-[#1F4E37] font-display font-bold text-sm">
                    2
                  </div>
                  <div>
                    <h2 className="text-lg sm:text-xl font-display font-bold text-charcoal">
                      Kies jouw betaaloptie
                    </h2>
                    <p className="text-xs sm:text-sm text-charcoal/65">
                      Klik op jouw gewenste optie om direct naar de veilige Mollie-betaalpagina te gaan. Na betaling keer je automatisch terug en wordt je betaling direct geregistreerd.
                    </p>
                  </div>
                </div>

                {returnedWithoutPaymentNotice && (
                  <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-950 flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      Je bent teruggekeerd naar het betalingsscherm. Klik hieronder op één van de betaalopties om je betaling via Mollie af te ronden.
                    </span>
                  </div>
                )}

                <div className="grid md:grid-cols-2 gap-5">
                  {/* OPTIE 1: VOORSCHOT €250 */}
                  <div className="rounded-3xl border-2 border-purple-accent/25 bg-lavender/20 p-6 flex flex-col justify-between gap-5 hover:border-purple-accent transition-all">
                    <div className="space-y-3">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-accent/15 text-purple-accent text-xs font-bold">
                        OPTIE 1
                      </span>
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
                      <div className="pt-1">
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
                            Het resterende bedrag van €200 dient uiterlijk <strong>{remainingTermText}</strong> voor aanvang van jouw expeditie betaald te worden (ten laatste op <strong>{remainingDueDateText}</strong>). Je ontvangt hiervoor tijdig een betalingsherinnering.
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={redirectingOption !== null}
                      onClick={() => handlePayWithMollie('voorschot')}
                      className="w-full flex items-center justify-center gap-2 px-6 py-4 rounded-2xl bg-purple-accent hover:bg-purple-accent/90 text-white font-display font-bold text-base transition-all shadow-md hover:shadow-lg disabled:opacity-60 cursor-pointer"
                    >
                      {redirectingOption === 'voorschot' ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Doorsturen naar Mollie...
                        </>
                      ) : (
                        <>
                          <CreditCard className="w-5 h-5" />
                          Betaal voorschot (€250)
                          <ArrowRight className="w-4 h-4" />
                        </>
                      )}
                    </button>
                  </div>

                  {/* OPTIE 2: VOLLEDIG BEDRAG €450 */}
                  <div className="rounded-3xl border-2 border-[#1F4E37]/25 bg-mint/30 p-6 flex flex-col justify-between gap-5 hover:border-[#1F4E37] transition-all">
                    <div className="space-y-3">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1F4E37] text-mint text-xs font-bold">
                        OPTIE 2 • ALLES IN 1 KEER
                      </span>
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
                      disabled={redirectingOption !== null}
                      onClick={() => handlePayWithMollie('volledig')}
                      className="w-full flex items-center justify-center gap-2 px-6 py-4 rounded-2xl bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white font-display font-bold text-base transition-all shadow-md hover:shadow-lg disabled:opacity-60 cursor-pointer"
                    >
                      {redirectingOption === 'volledig' ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Doorsturen naar Mollie...
                        </>
                      ) : (
                        <>
                          <CreditCard className="w-5 h-5" />
                          Betaal volledig bedrag (€450)
                          <ArrowRight className="w-4 h-4" />
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      <Footer />
    </div>
  );
}
