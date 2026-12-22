import type { MobileMoneyOperatorId } from './types';

export const VALID_OPERATORS: MobileMoneyOperatorId[] = ['airtel', 'vodacom', 'orange', 'africell'];

export interface OperatorDetectionResult {
  detectedOperator: MobileMoneyOperatorId | null;
  confidence: 'high' | 'ambiguous' | 'unknown';
  alternatives: MobileMoneyOperatorId[];
  requiresConfirmation: boolean;
  note?: string;
}

export function isValidRdcPhone(value: unknown): value is string {
  return typeof value === 'string' && /^0[0-9]{9}$/.test(value);
}

export function isValidOperatorId(value: unknown): value is MobileMoneyOperatorId {
  return typeof value === 'string' && (VALID_OPERATORS as string[]).includes(value);
}

/**
 * Normalizes DRC phone numbers coming from SMS payloads (+243XXXXXXXXX, 243XXXXXXXXX, 0XXXXXXXXX, spaces/dashes)
 * to the local 10-digit format starting with 0.
 */
export function normalizeRdcPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('0')) return digits;
  if (digits.length === 12 && digits.startsWith('243')) return `0${digits.slice(3)}`;
  if (digits.length === 9 && !digits.startsWith('0')) return `0${digits}`;
  return null;
}

/**
 * Detects probable operator from ARPTC prefix blocks while accounting for:
 * - Shared / overlapping prefixes (e.g. 091 between Africell and Orange)
 * - Potential Mobile Number Portability (MNP): prefixes are indicative, never absolute proof.
 */
export function detectRdcOperator(phone: string): OperatorDetectionResult {
  if (!isValidRdcPhone(phone)) {
    return {
      detectedOperator: null,
      confidence: 'unknown',
      alternatives: [...VALID_OPERATORS],
      requiresConfirmation: true,
      note: 'Numéro invalide : 10 chiffres commençant par 0 requis.',
    };
  }

  const prefix = phone.slice(0, 3);
  if (['096', '097', '098', '099'].includes(prefix)) {
    return {
      detectedOperator: 'airtel',
      confidence: 'high',
      alternatives: ['airtel'],
      requiresConfirmation: false,
      note: 'Préfixe indicatif Airtel RDC (modifiable en cas de portabilité du numéro).',
    };
  }
  if (['081', '082', '083'].includes(prefix)) {
    return {
      detectedOperator: 'vodacom',
      confidence: 'high',
      alternatives: ['vodacom'],
      requiresConfirmation: false,
      note: 'Préfixe indicatif Vodacom RDC (modifiable en cas de portabilité du numéro).',
    };
  }
  if (['080', '084', '085', '089'].includes(prefix)) {
    return {
      detectedOperator: 'orange',
      confidence: 'high',
      alternatives: ['orange'],
      requiresConfirmation: false,
      note: 'Préfixe indicatif Orange RDC (modifiable en cas de portabilité du numéro).',
    };
  }
  if (prefix === '090') {
    return {
      detectedOperator: 'africell',
      confidence: 'high',
      alternatives: ['africell'],
      requiresConfirmation: false,
      note: 'Préfixe indicatif Africell RDC (modifiable en cas de portabilité du numéro).',
    };
  }
  if (prefix === '091') {
    return {
      detectedOperator: null,
      confidence: 'ambiguous',
      alternatives: ['africell', 'orange'],
      requiresConfirmation: true,
      note: 'Le préfixe 091 est attribué de façon partagée (Africell / Orange). Veuillez confirmer manuellement votre opérateur.',
    };
  }

  return {
    detectedOperator: null,
    confidence: 'unknown',
    alternatives: [...VALID_OPERATORS],
    requiresConfirmation: true,
    note: `Le préfixe ${prefix} ne permet pas d’identifier l’opérateur avec certitude. Veuillez sélectionner votre opérateur manuellement.`,
  };
}

export function maskPhoneForLog(phone: string): string {
  if (!phone || phone.length < 6) return '***';
  return `${phone.slice(0, 3)}****${phone.slice(-3)}`;
}
