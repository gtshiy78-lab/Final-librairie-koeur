import type { MobileMoneyOperatorId } from './types.ts';

export const VALID_OPERATORS: MobileMoneyOperatorId[] = ['airtel', 'vodacom', 'orange', 'africell'];

export interface OperatorDetectionResult {
  detectedOperator: MobileMoneyOperatorId | null;
  confidence: 'high' | 'ambiguous' | 'unknown';
  alternatives: MobileMoneyOperatorId[];
  requiresConfirmation: boolean;
  note?: string;
}

export interface OperatorValidationSuccess {
  ok: true;
  operator: MobileMoneyOperatorId;
  confirmedByUser: boolean;
  detection: OperatorDetectionResult;
}

export interface OperatorValidationFailure {
  ok: false;
  error: string;
  requiresOperatorConfirmation: boolean;
  alternatives: MobileMoneyOperatorId[];
  detection: OperatorDetectionResult;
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
 * Detects probable operator from ARPTC (Autorité de Régulation de la Poste et des Télécommunications du Congo)
 * prefix allocation blocks.
 *
 * IMPORTANT LIMITATIONS:
 * 1. Shared / overlapping prefixes: e.g. `091` is shared between Africell and Orange — cannot be auto-selected.
 * 2. Unknown or newly allocated valid `0XXXXXXXXX` blocks: require explicit manual selection.
 * 3. Mobile Number Portability (MNP): a subscriber may keep their original prefix after porting to another
 *    operator. Therefore prefix detection is ALWAYS indicative, never definitive proof of the active network.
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
      note: 'Préfixe indicatif Airtel RDC (ARPTC). Modifiable avec confirmation explicite en cas de portabilité.',
    };
  }
  if (['081', '082', '083'].includes(prefix)) {
    return {
      detectedOperator: 'vodacom',
      confidence: 'high',
      alternatives: ['vodacom'],
      requiresConfirmation: false,
      note: 'Préfixe indicatif Vodacom RDC (ARPTC). Modifiable avec confirmation explicite en cas de portabilité.',
    };
  }
  if (['080', '084', '085', '089'].includes(prefix)) {
    return {
      detectedOperator: 'orange',
      confidence: 'high',
      alternatives: ['orange'],
      requiresConfirmation: false,
      note: 'Préfixe indicatif Orange RDC (ARPTC). Modifiable avec confirmation explicite en cas de portabilité.',
    };
  }
  if (prefix === '090') {
    return {
      detectedOperator: 'africell',
      confidence: 'high',
      alternatives: ['africell'],
      requiresConfirmation: false,
      note: 'Préfixe indicatif Africell RDC (ARPTC). Modifiable avec confirmation explicite en cas de portabilité.',
    };
  }
  if (prefix === '091') {
    return {
      detectedOperator: null,
      confidence: 'ambiguous',
      alternatives: ['africell', 'orange'],
      requiresConfirmation: true,
      note: 'Le préfixe 091 est partagé (Africell / Orange). Veuillez confirmer manuellement votre opérateur.',
    };
  }

  return {
    detectedOperator: null,
    confidence: 'unknown',
    alternatives: [...VALID_OPERATORS],
    requiresConfirmation: true,
    note: `Le préfixe ${prefix} ne permet pas d’identifier l’opérateur avec certitude (attribution ARPTC ou portabilité). Veuillez confirmer manuellement votre opérateur.`,
  };
}

/**
 * Strictly validates operator selection against ARPTC prefix detection:
 * - Rejects invalid phone numbers or unknown operator IDs.
 * - Ambiguous (`091`) and unknown prefixes REQUIRE both a valid operator AND `confirmedByUser === true`.
 * - If a client selects an operator DIFFERENT from a high-confidence detected prefix, it is REJECTED
 *   unless `confirmedByUser === true` (prevents silent mismatch while still supporting MNP portability).
 */
export function validateOperatorSelection(
  phone: string,
  requestedOperator: unknown,
  confirmedByUserRaw: unknown
): OperatorValidationSuccess | OperatorValidationFailure {
  const detection = detectRdcOperator(phone);
  const confirmedByUser = confirmedByUserRaw === true;

  if (!isValidRdcPhone(phone)) {
    return {
      ok: false,
      error: 'Numéro Mobile Money invalide (10 chiffres commençant par 0 requis).',
      requiresOperatorConfirmation: false,
      alternatives: [],
      detection,
    };
  }

  const hasRequestedOperator =
    requestedOperator !== undefined && requestedOperator !== null && requestedOperator !== '';

  if (hasRequestedOperator && !isValidOperatorId(requestedOperator)) {
    return {
      ok: false,
      error: 'Opérateur Mobile Money inconnu (airtel, vodacom, orange ou africell requis).',
      requiresOperatorConfirmation: true,
      alternatives: detection.alternatives,
      detection,
    };
  }

  const chosenOperator: MobileMoneyOperatorId | null = hasRequestedOperator
    ? (requestedOperator as MobileMoneyOperatorId)
    : detection.detectedOperator && !detection.requiresConfirmation
      ? detection.detectedOperator
      : null;

  if (!chosenOperator) {
    return {
      ok: false,
      error: detection.note || 'Veuillez sélectionner et confirmer manuellement votre opérateur Mobile Money.',
      requiresOperatorConfirmation: true,
      alternatives: detection.alternatives,
      detection,
    };
  }

  if (detection.requiresConfirmation && !confirmedByUser) {
    return {
      ok: false,
      error:
        detection.note ||
        'Ce préfixe nécessite une confirmation manuelle explicite de votre opérateur avant validation.',
      requiresOperatorConfirmation: true,
      alternatives: detection.alternatives,
      detection,
    };
  }

  // Strictly reject silent override of a high-confidence prefix (e.g. 097 Airtel submitted as Vodacom without confirmation)
  if (
    detection.detectedOperator &&
    chosenOperator !== detection.detectedOperator &&
    !confirmedByUser
  ) {
    return {
      ok: false,
      error: `Le préfixe ${phone.slice(0, 3)} correspond habituellement à ${detection.detectedOperator}, mais vous avez choisi ${chosenOperator}. Veuillez confirmer explicitement votre opérateur (ex. en cas de portabilité).`,
      requiresOperatorConfirmation: true,
      alternatives: [detection.detectedOperator, chosenOperator],
      detection,
    };
  }

  return {
    ok: true,
    operator: chosenOperator,
    confirmedByUser: confirmedByUser || (detection.detectedOperator !== null && chosenOperator !== detection.detectedOperator),
    detection,
  };
}

export function maskPhoneForLog(phone: string): string {
  if (!phone || phone.length < 6) return '***';
  return `${phone.slice(0, 3)}****${phone.slice(-3)}`;
}
