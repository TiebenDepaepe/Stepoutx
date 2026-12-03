import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Navbar from '@/components/Navbar';
import Footer from '@/components/Footer';
import type {
  BetalingStatus,
  DeelnemerBevestigingLookup,
  MollieMode,
  MollieTransactionStatus,
  PaymentType,
} from '@/types/inschrijving';
import {
  lookupDeelnemerBevestiging,
  submitReisBeslissing,
  calculateDefaultRemainingPaymentDate,
  isFebruariExpeditie,
} from '@/services/inschrijvingenService';
import {
  checkMolliePaymentStatus,
  createMolliePayment,
  getActiveMollieMode,
  type MolliePaymentStatusResult,
} from '@/services/mollieService';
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
  RefreshCw,
  FlaskConical,
  Lock,
} from 'lucide-react';

const VOORWAARDEN_PDF_PATH = '/algemene-voorwaarden-stepout.pdf';
const VOORWAARDEN_VERSIE = 'v2026.11 – Algemene Voorwaarden StepOut! Expedition BV';
const DEFAULT_CONFIRM_DEADLINE_ISO = '2026-12-03T21:00:00+01:00';
const PAYMENT_DEADLINE_ISO = '2026-12-05T20:00:00+01:00';
const IDENTITY_SESSION_KEY = 'plottwist_bevestiging_identity_v2';

function formatEuro(amount: number): string {
  const fixed = Number(amount || 0).toFixed(2);
  return `€${fixed.endsWith('.00') ? fixed.slice(0, -3) : fixed.replace('.', ',')}`;
}

export default function BevestigReis() {
  const [searchParams, setSearchParams] = useSearchParams();

  // Actieve Mollie-modus opgehaald van de server ('test' | 'live' | null)
  const [activeMode, setActiveMode] = useState<MollieMode | null>(null);
  const [mollieConfigured, setMollieConfigured] = useState<boolean>(true);
  const [mollieConfigError, setMollieConfigError] = useState<string | null>(null);

  // Deelnemer-identificatie
  const [voornaam, setVoornaam] = useState('');
  const [achternaam, setAchternaam] = useState('');
  const [email, setEmail] = useState('');
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [notAssignedMessage, setNotAssignedMessage] = useState<
    false | 'not_assigned' | 'email_mismatch'
  >(false);

  const [participant, setParticipant] = useState<DeelnemerBevestigingLookup | null>(null);

  // Stap 1: Bevestigen of Annuleren binnen deadline (nog zonder betaling)
  const [decisionChoice, setDecisionChoice] = useState<'bevestig' | 'annuleer' | null>(null);
  const [prijsChecked, setPrijsChecked] = useState(false);
  const [showPrijsInfo, setShowPrijsInfo] = useState(false);
  const [voorwaardenChecked, setVoorwaardenChecked] = useState(false);
  const [isSubmittingDecision, setIsSubmittingDecision] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  // Stap 2: Mollie Payments API betaalflow
  const [showVoorschotInfo, setShowVoorschotInfo] = useState(false);
  const [creatingPaymentType, setCreatingPaymentType] = useState<PaymentType | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // Terugkeer van Mollie (?payment_ref=<uuid>): altijd server-side gecontroleerd!
  const [isCheckingReturnStatus, setIsCheckingReturnStatus] = useState(false);
  const [returnTx, setReturnTx] = useState<MolliePaymentStatusResult['transaction'] | null>(null);
  const [returnCheckError, setReturnCheckError] = useState<string | null>(null);
  const [pollCount, setPollCount] = useState(0);

  // Live countdown klok
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Vraag actieve Mollie-modus (test of live) op bij de server
  useEffect(() => {
    getActiveMollieMode().then((res) => {
      setActiveMode(res.activeMode);
      setMollieConfigured(res.configured);
      if (!res.configured && res.error) {
        setMollieConfigError(res.error);
      }
    });
  }, []);

  // Herstel enkel voornaam/achternaam/email uit sessionStorage (nooit betaalstatus!)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(IDENTITY_SESSION_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        voornaam?: string;
        achternaam?: string;
        email?: string;
      };
      if (saved.voornaam) setVoornaam(saved.voornaam);
      if (saved.achternaam) setAchternaam(saved.achternaam);
      if (saved.email) setEmail(saved.email);
    } catch {
      // Negeer ongeldige sessionStorage
    }
  }, []);

  // Server-side controle bij terugkeer van de Mollie-betaalpagina (?payment_ref=...)
  const verifyPaymentRef = useCallback(async (paymentRef: string, silent = false) => {
    if (!silent) {
      setIsCheckingReturnStatus(true);
      setReturnCheckError(null);
    }

    const { data, error } = await checkMolliePaymentStatus(paymentRef);

    if (!silent) {
      setIsCheckingReturnStatus(false);
    }

    if (error || !data) {
      setReturnCheckError(
        error?.message ||
          'We konden de status van je betaling nog niet ophalen. Probeer opnieuw te vernieuwen.'
      );
      return null;
    }

    setActiveMode(data.activeMode);
    setMollieConfigured(true);
    setReturnTx(data.transaction);
    if (data.participant?.found) {
      setParticipant(data.participant);
    }
    return data;
  }, []);

  const paymentRefFromUrl = searchParams.get('payment_ref') || '';

  useEffect(() => {
    if (!paymentRefFromUrl) return;
    verifyPaymentRef(paymentRefFromUrl, false);
  }, [paymentRefFromUrl, verifyPaymentRef]);

  // Automatisch kort hercontroleren enkel wanneer Mollie 'pending' of 'authorized' meldt (max 8x om de 4s)
  useEffect(() => {
    if (!paymentRefFromUrl || !returnTx) return;
    const isInProgress = ['pending', 'authorized'].includes(returnTx.status);
    if (!isInProgress || pollCount >= 8) return;

    const timer = setTimeout(async () => {
      setPollCount((c) => c + 1);
      await verifyPaymentRef(paymentRefFromUrl, true);
    }, 4000);

    return () => clearTimeout(timer);
  }, [paymentRefFromUrl, returnTx, pollCount, verifyPaymentRef]);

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
    setReturnTx(null);
    setReturnCheckError(null);
    setDecisionChoice(null);
    setPrijsChecked(false);
    setVoorwaardenChecked(false);
    setDecisionError(null);
    setPaymentError(null);
    setCreatingPaymentType(null);

    const { data, error } = await lookupDeelnemerBevestiging(
      cleanVoornaam,
      cleanAchternaam,
      cleanEmail
    );
    setIsLookingUp(false);

    if (error) {
      setLookupError(
        'Er ging iets mis bij het controleren van je gegevens. Probeer het opnieuw.'
      );
      return;
    }

    if (!data || !data.found) {
      setNotAssignedMessage(
        data?.reason === 'email_mismatch' ? 'email_mismatch' : 'not_assigned'
      );
      return;
    }

    try {
      sessionStorage.setItem(
        IDENTITY_SESSION_KEY,
        JSON.stringify({
          voornaam: cleanVoornaam,
          achternaam: cleanAchternaam,
          email: cleanEmail,
        })
      );
    } catch {
      // Ignore storage errors
    }

    setParticipant(data);
  };

  // Bepaal de juiste betalingsgegevens passend bij de actieve servermodus (test vs live)
  const effectivePaymentSummary = useMemo(() => {
    if (!participant) {
      return {
        totaal: 450,
        betaald: 0,
        openstaand: 450,
        status: 'Wacht op bevestiging' as BetalingStatus,
        betaaldatum: null as string | null,
        mollieId: null as string | null,
      };
    }

    const totaal = Number(participant.totaal_bedrag ?? 450);
    const isTestMode = activeMode === 'test';
    const betaald = Number(
      (isTestMode ? participant.test_betaald_bedrag : participant.betaald_bedrag) ?? 0
    );
    const openstaand = Math.max(totaal - betaald, 0);
    const status = ((isTestMode
      ? participant.test_betaling_status
      : participant.betaling_status) ||
      (participant.reis_bevestigd
        ? 'Bevestigd (nog niet betaald)'
        : 'Wacht op bevestiging')) as BetalingStatus;
    const betaaldatum = isTestMode
      ? participant.test_betaaldatum ?? null
      : participant.betaaldatum ?? null;
    const mollieId = isTestMode
      ? participant.test_mollie_transactienummer ?? null
      : participant.mollie_transactienummer ?? null;

    return { totaal, betaald, openstaand, status, betaaldatum, mollieId };
  }, [participant, activeMode]);

  // Live aftelklok tot bevestigingsdeadline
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

  // Live aftelklok voor de betaling (per deelnemer of expeditie ingesteld in de database)
  const paymentCountdownInfo = useMemo(() => {
    const deadlineIso = participant?.uiterste_betaaldatum || PAYMENT_DEADLINE_ISO;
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
  }, [participant?.uiterste_betaaldatum, nowMs]);

  const isFullyPaid =
    effectivePaymentSummary.openstaand <= 0.005 && effectivePaymentSummary.betaald > 0;
  const isDepositOrPartiallyPaid =
    effectivePaymentSummary.betaald > 0 && effectivePaymentSummary.openstaand > 0.005;
  const isAnyAmountPaid = isFullyPaid || isDepositOrPartiallyPaid;

  const isCancelled =
    !isAnyAmountPaid &&
    (participant?.geannuleerd === true || effectivePaymentSummary.status === 'Geannuleerd');

  const isConfirmedAwaitingPayment =
    !isAnyAmountPaid &&
    !isCancelled &&
    (participant?.reis_bevestigd === true ||
      [
        'Bevestigd (nog niet betaald)',
        'Betaling in verwerking',
        'Betaling mislukt',
        'Betaling geannuleerd',
        'Betaling verlopen',
        'Terugbetaald',
      ].includes(effectivePaymentSummary.status));

  const isExpired =
    !isAnyAmountPaid &&
    !isCancelled &&
    !isConfirmedAwaitingPayment &&
    (countdownInfo.expired || effectivePaymentSummary.status === 'Betaaltermijn verstreken');

  // Stap 1 verzenden: Bevestig reis of Annuleer reis
  const handleSubmitDecision = async () => {
    if (!participant?.id) return;

    if (!decisionChoice) {
      setDecisionError('Duid eerst aan of je jouw reis wilt bevestigen of annuleren.');
      return;
    }

    if (decisionChoice === 'bevestig') {
      if (!prijsChecked) {
        setDecisionError(
          `Vink eerst aan dat je de betaling van ${formatEuro(effectivePaymentSummary.totaal)} bevestigt.`
        );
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
      VOORWAARDEN_VERSIE,
      email
    );

    setIsSubmittingDecision(false);

    if (error || !data) {
      setDecisionError(
        error?.message ||
          'Er ging iets mis bij het opslaan van je keuze. Probeer het opnieuw.'
      );
      return;
    }

    setParticipant(data);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Stap 2: Maak een echte Mollie-betaling aan via onze server-side Edge Function en stuur door
  const handleStartMolliePayment = async (paymentType: PaymentType) => {
    if (!participant?.id) return;

    if (!voornaam.trim() || !achternaam.trim() || !email.trim()) {
      setPaymentError(
        'Vul voor de veiligheid opnieuw je voornaam, achternaam en e-mailadres in om de betaling te starten.'
      );
      setParticipant(null);
      setSearchParams({}, { replace: true });
      return;
    }

    setCreatingPaymentType(paymentType);
    setPaymentError(null);

    const { data, error } = await createMolliePayment({
      inschrijvingId: participant.id,
      voornaam: voornaam.trim(),
      achternaam: achternaam.trim(),
      email: email.trim().toLowerCase(),
      paymentType,
    });

    if (error || !data?.checkoutUrl) {
      setCreatingPaymentType(null);
      setPaymentError(
        error?.message ||
          'De betaalsessie bij Mollie kon niet worden gestart. Probeer het opnieuw.'
      );
      return;
    }

    // Stuur deelnemer door naar de officiële beveiligde Mollie-betaalpagina
    window.location.href = data.checkoutUrl;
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
  const isFebTrip = isFebruariExpeditie(expeditieLabel);
  const remainingTermText = isFebTrip ? 'één maand' : 'twee maanden';
  const depositAmount = Math.min(250, effectivePaymentSummary.totaal);
  const remainingAfterDeposit = Math.max(effectivePaymentSummary.totaal - depositAmount, 0);

  const renderReturnTransactionBanner = (status: MollieTransactionStatus) => {
    if (status === 'paid') {
      return (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs sm:text-sm flex items-start gap-2.5">
          <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Betaling geverifieerd via Mollie!</p>
            <p className="mt-0.5 text-emerald-900/80">
              Transactie <span className="font-mono font-semibold">{returnTx?.mollie_payment_id}</span>{' '}
              ({formatEuro(returnTx?.bedrag || 0)}
              {returnTx?.method ? ` via ${returnTx.method}` : ''}) is succesvol bevestigd.
            </p>
          </div>
        </div>
      );
    }

    if (status === 'open') {
      return (
        <div className="p-5 rounded-2xl bg-amber-50 border-2 border-amber-200 text-amber-950 space-y-3">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-display font-bold text-sm sm:text-base">
                Je betaling bij Mollie is nog niet afgerond
              </p>
              <p className="text-xs sm:text-sm text-amber-900/85 mt-1 leading-relaxed">
                De transactie ({returnTx?.mollie_payment_id}) staat bij Mollie nog open en er is nog niets afgeschreven. Rond je betaling af op de Mollie-betaalpagina of kies hieronder opnieuw een betaaloptie.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {returnTx?.checkout_url && (
              <a
                href={returnTx.checkout_url}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1F4E37] hover:bg-[#183d2b] text-white text-xs font-semibold transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Ga verder met betalen bij Mollie
              </a>
            )}
            {paymentRefFromUrl && (
              <button
                type="button"
                onClick={() => verifyPaymentRef(paymentRefFromUrl, false)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-700/15 hover:bg-amber-700/25 text-amber-950 text-xs font-semibold transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Status opnieuw controleren
              </button>
            )}
          </div>
        </div>
      );
    }

    if (['pending', 'authorized'].includes(status)) {
      return (
        <div className="p-5 rounded-2xl bg-sky-50 border-2 border-sky-200 text-sky-950 space-y-3">
          <div className="flex items-start gap-3">
            <Loader2 className="w-5 h-5 text-sky-700 animate-spin shrink-0 mt-0.5" />
            <div>
              <p className="font-display font-bold text-sm sm:text-base">
                Je betaling wordt momenteel verwerkt bij Mollie...
              </p>
              <p className="text-xs sm:text-sm text-sky-900/80 mt-1 leading-relaxed">
                We markeren je betaling pas als betaald zodra Mollie de transactie definitief heeft bevestigd. Sommige betaalmethodes duren enkele seconden tot minuten.
              </p>
            </div>
          </div>
          {paymentRefFromUrl && (
            <button
              type="button"
              onClick={() => verifyPaymentRef(paymentRefFromUrl, false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-semibold transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Controleer betaalstatus opnieuw
            </button>
          )}
        </div>
      );
    }

    if (status === 'failed') {
      return (
        <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-900 text-xs sm:text-sm flex items-start gap-2.5">
          <XCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Je betaling is mislukt.</p>
            <p className="mt-0.5 text-red-800/85">
              De transactie ({returnTx?.mollie_payment_id}) kon niet worden afgerond. Je kan hieronder direct een nieuwe betaalpoging starten.
            </p>
          </div>
        </div>
      );
    }

    if (status === 'canceled') {
      return (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs sm:text-sm flex items-start gap-2.5">
          <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Je hebt de betaling geannuleerd.</p>
            <p className="mt-0.5 text-amber-900/85">
              Geen probleem — er is niets afgeschreven. Kies hieronder opnieuw je gewenste betaaloptie om je plaats definitief vast te leggen.
            </p>
          </div>
        </div>
      );
    }

    if (status === 'expired') {
      return (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs sm:text-sm flex items-start gap-2.5">
          <Clock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">De betaalsessie is verlopen.</p>
            <p className="mt-0.5 text-amber-900/85">
              Start hieronder een nieuwe betaling via Mollie om je plaats vast te leggen.
            </p>
          </div>
        </div>
      );
    }

    if (status === 'refunded' || status === 'partially_refunded') {
      return (
        <div className="p-4 rounded-2xl bg-purple-50 border border-purple-200 text-purple-950 text-xs sm:text-sm flex items-start gap-2.5">
          <Info className="w-5 h-5 text-purple-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">
              {status === 'refunded'
                ? 'Deze betaling is terugbetaald.'
                : 'Deze betaling is gedeeltelijk terugbetaald.'}
            </p>
            <p className="mt-0.5 text-purple-900/80">
              Terugbetaald bedrag: {formatEuro(returnTx?.refunded_amount || 0)}.
            </p>
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <Navbar />

      <main className="flex-1 pt-24 pb-20 md:pt-32 md:pb-28 relative overflow-hidden">
        {/* Decoratieve achtergrond */}
        <div className="absolute top-12 left-[8%] w-48 h-48 bg-lavender/40 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-12 right-[8%] w-56 h-56 bg-mint/40 rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 space-y-6">
          {/* TESTMODUS BANNER (alleen zichtbaar wanneer server op Mollie Test API-key staat) */}
          {activeMode === 'test' && (
            <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 text-amber-950 flex items-start gap-3 shadow-xs">
              <FlaskConical className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="text-xs sm:text-sm leading-relaxed">
                <p className="font-display font-bold">
                  Mollie Testmodus actief
                </p>
                <p className="text-amber-900/85">
                  Betalingen op deze pagina lopen via de Mollie Test API. Er wordt geen echt geld afgeschreven en testbetalingen blijven volledig gescheiden van echte betalingen.
                </p>
              </div>
            </div>
          )}

          {/* SERVER CONFIGURATIE WAARSCHUWING */}
          {!mollieConfigured && mollieConfigError && (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-900 text-xs sm:text-sm flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Betalingssysteem nog niet geactiveerd</p>
                <p className="mt-0.5 text-red-800/85">{mollieConfigError}</p>
              </div>
            </div>
          )}

          {/* LAADSCHERM BIJ SERVER-SIDE VERIFICATIE NA TERUGKEER VAN MOLLIE */}
          {isCheckingReturnStatus && (
            <div className="bg-white rounded-3xl p-8 sm:p-12 shadow-soft border-2 border-[#1F4E37]/20 text-center space-y-4 animate-fadeIn">
              <Loader2 className="w-10 h-10 text-[#1F4E37] animate-spin mx-auto" />
              <h2 className="text-2xl font-display font-bold text-charcoal">
                We controleren je betaalstatus bij Mollie...
              </h2>
              <p className="text-sm sm:text-base text-charcoal/70">
                Een ogenblik geduld, we verifiëren je transactie rechtstreeks via de beveiligde Mollie API.
              </p>
            </div>
          )}

          {returnCheckError && !isCheckingReturnStatus && (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
              <div className="space-y-2">
                <p className="font-semibold">{returnCheckError}</p>
                {paymentRefFromUrl && (
                  <button
                    type="button"
                    onClick={() => verifyPaymentRef(paymentRefFromUrl, false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-700 text-white text-xs font-semibold hover:bg-red-800"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Opnieuw controleren
                  </button>
                )}
              </div>
            </div>
          )}

          {/* STAP 0: DEELNEMER IDENTIFICEREN */}
          {!isCheckingReturnStatus && !participant && (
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
                  Vul hieronder je voornaam, achternaam en het e-mailadres in waarmee je je hebt ingeschreven om je selectie te bekijken, je deelname te bevestigen of je betaling af te ronden.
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

          {/* SCHERM A: SUCCESVOLLE BETALING (VOORSCHOT OF VOLLEDIG BETAALD, GEVERIFIEERD DOOR MOLLIE) */}
          {!isCheckingReturnStatus && participant && isAnyAmountPaid && (
            <div className="bg-white rounded-3xl p-6 sm:p-8 md:p-10 shadow-soft border-2 border-[#1F4E37]/20 space-y-8 animate-fadeIn">
              {returnTx && renderReturnTransactionBanner(returnTx.status)}

              <div className="text-center space-y-4">
                <div className="w-20 h-20 rounded-3xl bg-mint text-[#1F4E37] flex items-center justify-center mx-auto shadow-md">
                  <PartyPopper className="w-10 h-10" />
                </div>
                <span className="inline-flex items-center gap-2 px-4 py-1.5 bg-mint rounded-full text-xs sm:text-sm font-bold text-[#1F4E37]">
                  <CheckCircle2 className="w-4 h-4" />
                  {isFullyPaid ? 'VOLLEDIG BETAALD • DEELNAME BEVESTIGD' : 'VOORSCHOT BETAALD • DEELNAME BEVESTIGD'}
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
                  Jouw expeditie- &amp; betaaloverzicht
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
                      Totale reisprijs
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                      {formatEuro(effectivePaymentSummary.totaal)} incl. btw
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Reeds betaald bedrag
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-emerald-700 mt-1">
                      {formatEuro(effectivePaymentSummary.betaald)} incl. btw
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Openstaand bedrag
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-charcoal mt-1">
                      {effectivePaymentSummary.openstaand > 0
                        ? `${formatEuro(effectivePaymentSummary.openstaand)} incl. btw`
                        : '€0 (Volledig betaald)'}
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Mollie-transactie-ID
                    </p>
                    <p className="text-sm sm:text-base font-mono font-semibold text-charcoal mt-1 break-all">
                      {effectivePaymentSummary.mollieId || '—'}
                    </p>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-charcoal/10 sm:col-span-2">
                    <p className="text-xs uppercase tracking-wider text-charcoal/55 font-semibold">
                      Betaaldeadline resterend bedrag
                    </p>
                    <p className="text-sm sm:text-base font-semibold text-charcoal mt-1">
                      {effectivePaymentSummary.openstaand > 0
                        ? `${remainingDueDateText} (uiterlijk ${remainingTermText} voor aanvang van jouw expeditie)`
                        : 'Niet van toepassing — je hebt het volledige reisbedrag al betaald.'}
                    </p>
                  </div>
                </div>
              </div>

              {/* RESTBETALING KNOP (wanneer enkel het voorschot betaald is) */}
              {isDepositOrPartiallyPaid && (
                <div className="rounded-3xl bg-lavender/25 border-2 border-purple-accent/25 p-6 space-y-4">
                  <div>
                    <h3 className="text-lg font-display font-bold text-charcoal">
                      Wil je het resterende bedrag nu al voldoen?
                    </h3>
                    <p className="text-xs sm:text-sm text-charcoal/75 mt-1 leading-relaxed">
                      Je kan het openstaande saldo van{' '}
                      <strong>{formatEuro(effectivePaymentSummary.openstaand)} incl. btw</strong> nu meteen of later (uiterlijk op{' '}
                      <strong>{remainingDueDateText}</strong>) veilig betalen via Mollie.
                    </p>
                  </div>

                  {paymentError && (
                    <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
                      <span>{paymentError}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={creatingPaymentType !== null || !mollieConfigured}
                    onClick={() => handleStartMolliePayment('restbetaling')}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white font-display font-bold text-sm sm:text-base transition-all shadow-md hover:shadow-lg disabled:opacity-60"
                  >
                    {creatingPaymentType === 'restbetaling' ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Beveiligde Mollie-betaalpagina openen...
                      </>
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4" />
                        Betaal resterend bedrag ({formatEuro(effectivePaymentSummary.openstaand)})
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setParticipant(null);
                    setReturnTx(null);
                    setSearchParams({}, { replace: true });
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
          {!isCheckingReturnStatus && participant && isCancelled && (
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
                <a
                  href="mailto:daria@stepoutx.com"
                  className="text-purple-accent font-semibold hover:underline"
                >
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

          {/* SCHERM C: BEVESTIGINGSTERMIJN VERSTREKEN */}
          {!isCheckingReturnStatus && participant && isExpired && (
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
                    setSearchParams({}, { replace: true });
                  }}
                  className="text-xs sm:text-sm text-charcoal/55 hover:text-charcoal underline"
                >
                  Terug naar naam invullen
                </button>
              </div>
            </div>
          )}

          {/* SCHERM 1: BEVESTIGEN OF ANNULEREN BINNEN DEADLINE */}
          {!isCheckingReturnStatus &&
            participant &&
            !isAnyAmountPaid &&
            !isCancelled &&
            !isExpired &&
            !isConfirmedAwaitingPayment && (
              <div className="space-y-6 animate-fadeIn">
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
                        {formatEuro(effectivePaymentSummary.totaal)} incl. btw
                      </p>
                    </div>
                  </div>

                  {/* Live aftelklok */}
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

                {/* STAP 1: KEUZE BEVESTIGEN OF ANNULEREN */}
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
                        Duid hieronder jouw keuze aan. Na bevestiging ga je door naar de beveiligde Mollie-betaalopties.
                      </p>
                    </div>
                  </div>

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

                  {decisionChoice === 'bevestig' && (
                    <div className="space-y-4 pt-3 border-t border-charcoal/10 animate-fadeIn">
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
                              Ik bevestig mijn betaling van {formatEuro(effectivePaymentSummary.totaal)} inclusief btw *
                            </span>
                          </label>

                          <button
                            type="button"
                            onClick={() => setShowPrijsInfo((prev) => !prev)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-purple-accent/25 text-xs font-semibold text-purple-accent hover:bg-lavender/40 transition-colors shrink-0"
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
                            Je kan kiezen om nu het voorschot van {formatEuro(depositAmount)} te betalen (uiterlijk voor {paymentCountdownInfo.formattedDeadline}) en het resterende bedrag van {formatEuro(remainingAfterDeposit)} uiterlijk {remainingTermText} voor vertrek ({remainingDueDateText}), of meteen het volledige bedrag van {formatEuro(effectivePaymentSummary.totaal)}.
                          </div>
                        )}
                      </div>

                      <div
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

          {/* SCHERM 2: BEVEILIGD MOLLIE API BETALINGSSCHERM (NA BEVESTIGING, NOG NIET BETAALD) */}
          {!isCheckingReturnStatus && participant && isConfirmedAwaitingPayment && (
            <div className="space-y-6 animate-fadeIn">
              {returnTx && renderReturnTransactionBanner(returnTx.status)}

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
                      setReturnTx(null);
                      setSearchParams({}, { replace: true });
                    }}
                    className="text-xs font-medium text-charcoal/55 hover:text-charcoal underline"
                  >
                    Niet {participant.naam}? Wijzig naam
                  </button>
                </div>

                <div>
                  <h1 className="text-2xl sm:text-3xl md:text-4xl font-display font-bold text-charcoal leading-tight">
                    Yes! De eerste stap naar jouw PlotTwist-avontuur is gezet. Rond je betaling veilig af via Mollie en maak je klaar voor onvergetelijke herinneringen met zeven onbekenden!
                  </h1>
                </div>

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
                      Betalen uiterlijk voor
                    </p>
                    <p className="text-base sm:text-lg font-display font-bold text-amber-950 mt-1">
                      {paymentCountdownInfo.formattedDeadline}
                    </p>
                  </div>
                </div>

                {/* Live aftelklok voor de betaling (opgehaald uit de database per deelnemer/expeditie) */}
                <div className="p-4 sm:p-5 rounded-2xl bg-amber-50/90 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start sm:items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                      <Clock className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-sm sm:text-base font-display font-bold text-amber-950 italic">
                        {paymentCountdownInfo.expired
                          ? `(De betaaldeadline van ${paymentCountdownInfo.formattedDeadline} is verstreken.)`
                          : paymentCountdownInfo.days > 0
                            ? `(Je hebt nog ${paymentCountdownInfo.days} ${paymentCountdownInfo.days === 1 ? 'dag' : 'dagen'}, ${paymentCountdownInfo.hours} uur en ${paymentCountdownInfo.minutes} min om jouw betaling af te ronden.)`
                            : `(Je hebt nog ${paymentCountdownInfo.totalHours} uur en ${paymentCountdownInfo.minutes} minuten om jouw betaling af te ronden.)`}
                      </p>
                      <p className="text-xs text-amber-900/75 mt-0.5">
                        Deadline betaling: {paymentCountdownInfo.formattedDeadline}
                      </p>
                    </div>
                  </div>

                  {!paymentCountdownInfo.expired && (
                    <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                      {paymentCountdownInfo.days > 0 && (
                        <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[54px]">
                          <span className="block text-base font-display font-bold text-charcoal leading-none">
                            {String(paymentCountdownInfo.days).padStart(2, '0')}
                          </span>
                          <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                            {paymentCountdownInfo.days === 1 ? 'dag' : 'dgn'}
                          </span>
                        </div>
                      )}
                      <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[54px]">
                        <span className="block text-base font-display font-bold text-charcoal leading-none">
                          {String(
                            paymentCountdownInfo.days > 0
                              ? paymentCountdownInfo.hours
                              : paymentCountdownInfo.totalHours
                          ).padStart(2, '0')}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                          uur
                        </span>
                      </div>
                      <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[54px]">
                        <span className="block text-base font-display font-bold text-charcoal leading-none">
                          {String(paymentCountdownInfo.minutes).padStart(2, '0')}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                          min
                        </span>
                      </div>
                      <div className="px-3 py-1.5 rounded-xl bg-white border border-amber-200 text-center min-w-[54px]">
                        <span className="block text-base font-display font-bold text-charcoal leading-none">
                          {String(paymentCountdownInfo.seconds).padStart(2, '0')}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider text-charcoal/60 font-semibold">
                          sec
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* BETAALOPTIES VIA MOLLIE PAYMENTS API */}
              <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-soft border border-charcoal/10 space-y-6">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-mint flex items-center justify-center text-[#1F4E37] font-display font-bold text-sm">
                      2
                    </div>
                    <div>
                      <h2 className="text-lg sm:text-xl font-display font-bold text-charcoal">
                        Kies jouw betaaloptie
                      </h2>
                      <p className="text-xs sm:text-sm text-charcoal/65">
                        Je wordt doorgestuurd naar de officiële beveiligde Mollie-betaalpagina. Je betaling wordt automatisch op de server geverifieerd.
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-gray-100 text-charcoal/70 text-xs font-semibold">
                    <Lock className="w-3.5 h-3.5 text-[#1F4E37]" />
                    Beveiligd door Mollie
                  </span>
                </div>

                {paymentError && (
                  <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex items-start gap-2.5">
                    <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                    <span>{paymentError}</span>
                  </div>
                )}

                <div className="grid md:grid-cols-2 gap-5">
                  {/* OPTIE 1: VOORSCHOT €250 */}
                  <div className="rounded-3xl border-2 border-purple-accent/25 bg-lavender/20 p-6 flex flex-col justify-between gap-5 hover:border-purple-accent transition-all">
                    <div className="space-y-3">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-accent/15 text-purple-accent text-xs font-bold">
                        OPTIE 1 • VOORSCHOT
                      </span>
                      <h3 className="text-xl font-display font-bold text-charcoal">
                        Betaal jouw voorschot
                      </h3>
                      <div className="text-3xl font-display font-bold text-purple-accent">
                        {formatEuro(depositAmount)}{' '}
                        <span className="text-sm font-normal text-charcoal/65">incl. btw</span>
                      </div>
                      <p className="text-sm text-charcoal/80 leading-relaxed">
                        Bevestig jouw plaats door nu het voorschot te betalen. Het resterende bedrag van{' '}
                        <strong>{formatEuro(remainingAfterDeposit)}</strong> wordt automatisch berekend.
                      </p>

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
                            Het resterende bedrag van{' '}
                            <strong>{formatEuro(remainingAfterDeposit)}</strong> dient uiterlijk{' '}
                            <strong>{remainingTermText}</strong> voor aanvang van jouw expeditie betaald te worden (ten laatste op{' '}
                            <strong>{remainingDueDateText}</strong>). Je ontvangt hiervoor tijdig een herinnering en kan het restbedrag ook eenvoudig via deze pagina betalen.
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={creatingPaymentType !== null || !mollieConfigured}
                      onClick={() => handleStartMolliePayment('voorschot')}
                      className="w-full flex items-center justify-center gap-2 px-6 py-4 rounded-2xl bg-purple-accent hover:bg-purple-accent/90 text-white font-display font-bold text-base transition-all shadow-md hover:shadow-lg disabled:opacity-60 cursor-pointer"
                    >
                      {creatingPaymentType === 'voorschot' ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Naar Mollie-betaalpagina...
                        </>
                      ) : (
                        <>
                          <CreditCard className="w-5 h-5" />
                          Betaal voorschot ({formatEuro(depositAmount)})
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
                        {formatEuro(effectivePaymentSummary.totaal)}{' '}
                        <span className="text-sm font-normal text-charcoal/65">incl. btw</span>
                      </div>
                      <p className="text-sm text-charcoal/80 leading-relaxed">
                        Betaal jouw volledige expeditie in één keer inclusief btw en je hoeft later niets meer te betalen.
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={creatingPaymentType !== null || !mollieConfigured}
                      onClick={() => handleStartMolliePayment('volledig')}
                      className="w-full flex items-center justify-center gap-2 px-6 py-4 rounded-2xl bg-[#1F4E37] hover:bg-[#1F4E37]/90 text-white font-display font-bold text-base transition-all shadow-md hover:shadow-lg disabled:opacity-60 cursor-pointer"
                    >
                      {creatingPaymentType === 'volledig' ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Naar Mollie-betaalpagina...
                        </>
                      ) : (
                        <>
                          <CreditCard className="w-5 h-5" />
                          Betaal volledig bedrag ({formatEuro(effectivePaymentSummary.totaal)})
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
