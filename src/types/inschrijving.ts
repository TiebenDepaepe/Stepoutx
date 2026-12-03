export type MollieMode = 'test' | 'live';
export type PaymentType = 'voorschot' | 'volledig' | 'restbetaling';
export type MollieTransactionStatus =
  | 'open'
  | 'pending'
  | 'authorized'
  | 'paid'
  | 'canceled'
  | 'expired'
  | 'failed'
  | 'refunded'
  | 'partially_refunded';

export interface BetalingTransaction {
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
  valuta: string;
  status: MollieTransactionStatus;
  refunded_amount: number;
  method: string | null;
  description: string;
  checkout_url: string | null;
  paid_at: string | null;
  failed_at: string | null;
  canceled_at: string | null;
  expired_at: string | null;
  refunded_at: string | null;
  last_webhook_at: string | null;
  webhook_event_count: number;
  created_at: string;
  updated_at: string;
}

export interface Inschrijving {
  id: string;
  created_at: string;
  
  // Personal info
  naam: string;
  leeftijd?: number | null;
  geboortedatum?: string | null;
  woonplaats: string;
  gsm: string;
  email: string;
  instagram: string | null;
  huidige_bezigheid?: string | null;
  studie_uitleg?: string | null;
  werk_uitleg?: string | null;
  bezigheid_anders_uitleg?: string | null;
  expeditie_voorkeur?: string | null;
  
  // Availability & Motivation
  beschikbaarheid: string[];
  motivatie: string;
  
  // Goals & Personality
  doelen: string[];
  persoonlijkheid: string[];
  groepsrol?: string | null;
  nieuwe_groep?: string | null;
  nieuwe_groep_extra?: string | null;
  rol_vriendengroep?: string | null;
  rol_vriendengroep_extra?: string | null;
  sociaal_meerdaagse?: string | null;
  sociaal_meerdaagse_extra?: string | null;
  vrije_tijd_interesses?: string[] | null;
  vrije_tijd_anders?: string | null;
  
  // Questions (legacy & active)
  spannendst?: string | null;
  ongemakkelijk?: string | null;
  waarom_passen?: string | null;
  wat_spreekt_aan?: string | null;
  extra_info_groep?: string | null;
  
  // Self ratings (legacy)
  sportiviteit?: string | null;
  sociale_interactie?: string | null;
  zelfstandigheid?: string | null;

  // Wandelen & Fysiek
  km_wandelen?: string | null;
  meerdere_dagen_wandelen?: string | null;
  fysieke_uitdaging?: string | null;
  reactie_regen_moeheid?: string | null;
  omgang_trager_wandelen?: string | null;
  eigen_moeheid?: string | null;
  omgang_groepsbeslissing?: string | null;
  omgang_irritaties_conflicten?: string | null;
  ergernissen_anderen?: string | null;
  type_persoon_botsen?: string | null;
  behoefte_groep_moeilijk?: string | null;
  reden_stoppen?: string | null;
  
  // Vrienden
  vrienden_ingeschreven?: boolean | null;
  vrienden_namen?: string | null;
  
  // Medical
  medisch: boolean;
  medisch_uitleg: string | null;
  
  // Emergency contact
  noodcontact_naam: string;
  noodcontact_gsm: string;
  
  // Media (stored in 'uploads' bucket)
  foto_url: string | null;
  video_url: string | null;

  // Akkoord & voorwaarden
  akkoord_voorwaarden?: boolean | null;
  akkoord_privacy?: boolean | null;
  akkoord_aanvraag?: boolean | null;
  akkoord_prijs?: string | null;

  // Bevestigings- & betalingssysteem (LIVE)
  betaling_status?: BetalingStatus | null;
  totaal_bedrag?: number | null;
  betaald_bedrag?: number | null;
  betaaldatum?: string | null;
  mollie_transactienummer?: string | null;
  uiterste_bevestigingsdatum?: string | null;
  uiterste_betaaldatum?: string | null;
  uiterste_resterende_betaaldatum?: string | null;
  bevestiging_voorwaarden_akkoord?: boolean | null;
  bevestiging_voorwaarden_datum?: string | null;
  bevestiging_voorwaarden_versie?: string | null;
  bevestiging_voorwaarden_naam?: string | null;
  gekozen_betaaloptie?: 'voorschot' | 'volledig' | null;
  reis_bevestigd?: boolean | null;
  reis_bevestigd_datum?: string | null;
  prijs_bevestigd?: boolean | null;
  geannuleerd?: boolean | null;
  geannuleerd_datum?: string | null;

  // Gescheiden TEST-betalingsvelden (Mollie testmodus)
  test_betaling_status?: BetalingStatus | null;
  test_betaald_bedrag?: number | null;
  test_betaaldatum?: string | null;
  test_mollie_transactienummer?: string | null;
  
  // Admin fields (optional - for future use)
  status?: 'nieuw' | 'beoordeeld' | 'goedgekeurd' | 'afgewezen';
  notities?: string | null;
  toegewezen_reis?: string | null;
  wachtrij_reis?: string | null;
  beoordeling_kleur?: 'groen' | 'oranje' | 'rood' | null;
}

export type BetalingStatus =
  | 'Wacht op bevestiging'
  | 'Bevestigd (nog niet betaald)'
  | 'Algemene voorwaarden aanvaard'
  | 'Betaling in verwerking'
  | 'Voorschot betaald'
  | 'Volledig betaald'
  | 'Betaling mislukt'
  | 'Betaling geannuleerd'
  | 'Betaling verlopen'
  | 'Terugbetaald'
  | 'Gedeeltelijk terugbetaald'
  | 'Geannuleerd'
  | 'Betaaltermijn verstreken';

export interface DeelnemerBevestigingLookup {
  found: boolean;
  reason?: 'email_mismatch';
  id?: string;
  naam?: string;
  toegewezen_reis?: string;
  expeditie_datum?: string;
  totaal_bedrag?: number;
  betaald_bedrag?: number;
  openstaand_bedrag?: number;
  betaling_status?: BetalingStatus;
  betaaldatum?: string | null;
  mollie_transactienummer?: string | null;
  test_betaald_bedrag?: number;
  test_openstaand_bedrag?: number;
  test_betaling_status?: BetalingStatus;
  test_betaaldatum?: string | null;
  test_mollie_transactienummer?: string | null;
  uiterste_bevestigingsdatum?: string;
  uiterste_betaaldatum?: string | null;
  uiterste_resterende_betaaldatum?: string | null;
  bevestiging_voorwaarden_akkoord?: boolean;
  bevestiging_voorwaarden_datum?: string | null;
  bevestiging_voorwaarden_versie?: string | null;
  gekozen_betaaloptie?: 'voorschot' | 'volledig' | null;
  reis_bevestigd?: boolean;
  reis_bevestigd_datum?: string | null;
  prijs_bevestigd?: boolean;
  geannuleerd?: boolean;
  geannuleerd_datum?: string | null;
}

// For displaying in the admin list - derived from Inschrijving
export interface InschrijvingListItem {
  id: string;
  created_at: string;
  naam: string;
  email: string;
  leeftijd: number;
  woonplaats: string;
  status?: 'nieuw' | 'beoordeeld' | 'goedgekeurd' | 'afgewezen';
}
