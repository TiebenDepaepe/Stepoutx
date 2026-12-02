export type ExpeditieVoorkeurCategory =
  | 'beide'
  | 'voorkeur_nl_de'
  | 'voorkeur_italie'
  | 'uitsluitend_nl_de'
  | 'uitsluitend_italie'
  | 'legacy_nl_de'
  | 'legacy_italie'
  | 'geen_voorkeur';

export interface ExpeditieVoorkeurOption {
  value: string;
  label: string;
  category: Exclude<ExpeditieVoorkeurCategory, 'legacy_nl_de' | 'legacy_italie' | 'geen_voorkeur'>;
  isPreferenceOpenForBoth: boolean;
  allowsNlDe: boolean;
  allowsItalie: boolean;
  isExclusive: boolean;
}

export const EXPEDITIE_VOORKEUR_OPTIONS: ExpeditieVoorkeurOption[] = [
  {
    value: 'Beide expedities spreken mij aan.',
    label: 'Beide expedities spreken mij aan.',
    category: 'beide',
    isPreferenceOpenForBoth: false,
    allowsNlDe: true,
    allowsItalie: true,
    isExclusive: false,
  },
  {
    value: 'Voorkeur voor Nederland/Duitsland, maar ik sta open voor beide.',
    label: 'Voorkeur voor Nederland/Duitsland, maar ik sta open voor beide.',
    category: 'voorkeur_nl_de',
    isPreferenceOpenForBoth: true,
    allowsNlDe: true,
    allowsItalie: true,
    isExclusive: false,
  },
  {
    value: 'Voorkeur voor Italië, maar ik sta open voor beide.',
    label: 'Voorkeur voor Italië, maar ik sta open voor beide.',
    category: 'voorkeur_italie',
    isPreferenceOpenForBoth: true,
    allowsNlDe: true,
    allowsItalie: true,
    isExclusive: false,
  },
  {
    value: 'Ik wil uitsluitend mee naar Nederland/Duitsland.',
    label: 'Ik wil uitsluitend mee naar Nederland/Duitsland.',
    category: 'uitsluitend_nl_de',
    isPreferenceOpenForBoth: false,
    allowsNlDe: true,
    allowsItalie: false,
    isExclusive: true,
  },
  {
    value: 'Ik wil uitsluitend mee naar Italië.',
    label: 'Ik wil uitsluitend mee naar Italië.',
    category: 'uitsluitend_italie',
    isPreferenceOpenForBoth: false,
    allowsNlDe: false,
    allowsItalie: true,
    isExclusive: true,
  },
];

export interface ClassifiedExpeditieVoorkeur {
  category: ExpeditieVoorkeurCategory;
  allowsNlDe: boolean;
  allowsItalie: boolean;
  isExclusive: boolean;
  isPreferenceOpenForBoth: boolean;
  prefersItalie: boolean;
  badgeLabel: string;
  badgeClassName: string;
}

/**
 * Classificeert zowel de 5 nieuwe antwoordmogelijkheden als oudere waarden uit de database,
 * zodat matching en filters altijd strikt rekening houden met uitsluitende bestemmingskeuzes.
 */
export function classifyExpeditieVoorkeur(
  raw?: string | null
): ClassifiedExpeditieVoorkeur {
  const normalized = (raw || '').trim().toLowerCase();

  if (!normalized || normalized.includes('geen voorkeur') || normalized.includes('aan jou')) {
    return {
      category: 'geen_voorkeur',
      allowsNlDe: true,
      allowsItalie: true,
      isExclusive: false,
      isPreferenceOpenForBoth: false,
      prefersItalie: false,
      badgeLabel: '🌍 Geen voorkeur',
      badgeClassName: 'bg-purple-100 text-purple-900',
    };
  }

  // 1. Beide expedities
  if (normalized.includes('beide expedities spreken mij aan')) {
    return {
      category: 'beide',
      allowsNlDe: true,
      allowsItalie: true,
      isExclusive: false,
      isPreferenceOpenForBoth: false,
      prefersItalie: false,
      badgeLabel: '🌍 Beide expedities',
      badgeClassName: 'bg-purple-100 text-purple-900',
    };
  }

  // 2. Voorkeur voor NL/DE, open voor beide
  if (
    normalized.includes('voorkeur voor nederland') &&
    normalized.includes('open voor beide')
  ) {
    return {
      category: 'voorkeur_nl_de',
      allowsNlDe: true,
      allowsItalie: true,
      isExclusive: false,
      isPreferenceOpenForBoth: true,
      prefersItalie: false,
      badgeLabel: '🇳🇱🇩🇪 Voorkeur NL/DE (open)',
      badgeClassName: 'bg-sky-100 text-sky-900',
    };
  }

  // 3. Voorkeur voor Italië, open voor beide
  if (
    normalized.includes('voorkeur voor itali') &&
    normalized.includes('open voor beide')
  ) {
    return {
      category: 'voorkeur_italie',
      allowsNlDe: true,
      allowsItalie: true,
      isExclusive: false,
      isPreferenceOpenForBoth: true,
      prefersItalie: true,
      badgeLabel: '🇮🇹 Voorkeur Italië (open)',
      badgeClassName: 'bg-amber-100 text-amber-900',
    };
  }

  // 4. Uitsluitend NL/DE (of ex-deelnemer opnieuw voor NL/DE)
  if (
    (normalized.includes('uitsluitend') || normalized.includes('enkel') || normalized.includes('opnieuw')) &&
    normalized.includes('nederland')
  ) {
    return {
      category: 'uitsluitend_nl_de',
      allowsNlDe: true,
      allowsItalie: false,
      isExclusive: true,
      isPreferenceOpenForBoth: false,
      prefersItalie: false,
      badgeLabel: '🔒 Uitsluitend NL/DE',
      badgeClassName: 'bg-sky-200 text-sky-950 border border-sky-400',
    };
  }

  // 5. Uitsluitend Italië (of ex-deelnemer Enkel Italië)
  if (
    (normalized.includes('uitsluitend') || normalized.includes('enkel')) &&
    normalized.includes('itali')
  ) {
    return {
      category: 'uitsluitend_italie',
      allowsNlDe: false,
      allowsItalie: true,
      isExclusive: true,
      isPreferenceOpenForBoth: false,
      prefersItalie: true,
      badgeLabel: '🔒 Uitsluitend Italië',
      badgeClassName: 'bg-amber-200 text-amber-950 border border-amber-500',
    };
  }

  // Legacy: Italië (+€145)
  if (normalized.includes('itali')) {
    return {
      category: 'legacy_italie',
      allowsNlDe: false,
      allowsItalie: true,
      isExclusive: false,
      isPreferenceOpenForBoth: false,
      prefersItalie: true,
      badgeLabel: '🇮🇹 Italië',
      badgeClassName: 'bg-amber-100 text-amber-900',
    };
  }

  // Legacy: Nederland / Duitsland
  if (normalized.includes('nederland') || normalized.includes('duitsland')) {
    return {
      category: 'legacy_nl_de',
      allowsNlDe: true,
      allowsItalie: false,
      isExclusive: false,
      isPreferenceOpenForBoth: false,
      prefersItalie: false,
      badgeLabel: '🇳🇱🇩🇪 NL / DE',
      badgeClassName: 'bg-sky-100 text-sky-900',
    };
  }

  return {
    category: 'geen_voorkeur',
    allowsNlDe: true,
    allowsItalie: true,
    isExclusive: false,
    isPreferenceOpenForBoth: false,
    prefersItalie: false,
    badgeLabel: '🌍 Beide / Open',
    badgeClassName: 'bg-gray-100 text-gray-700',
  };
}
