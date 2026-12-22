import type { MobileMoneyOperatorId, OperatorDetectionResult, OperatorInfo } from '../types/app';
import { BENEFICIARY_NAME, BENEFICIARY_NETWORK, BENEFICIARY_NUMBER } from './catalog';

export const RDC_OPERATORS: OperatorInfo[] = [
  {
    id: 'airtel',
    name: 'Airtel Money',
    shortName: 'Airtel',
    logoUrl: '/assets/operators/airtel.svg',
    logoAlt: 'Logo officiel Airtel',
    brandColor: '#ED1D24',
    prefixes: ['096', '097', '098', '099'],
    prefixNote: 'Préfixe indicatif Airtel RDC (modifiable en cas de portabilité du numéro).',
    instructionsConfigured: false,
    crossNetworkNote: `Transfert intra-réseau : votre numéro Airtel Money envoie directement vers le compte bénéficiaire ${BENEFICIARY_NETWORK}.`,
    stepsTemplate: [
      'Ouvrez le menu Airtel Money vérifié de votre opérateur (code USSD exact à renseigner après confirmation officielle Airtel RDC).',
      'Sélectionnez la rubrique de transfert / envoi d’argent.',
      `Saisissez le numéro bénéficiaire ${BENEFICIARY_NUMBER} (${BENEFICIARY_NAME}).`,
      'Saisissez le montant exact de votre commande en Francs Congolais (FC).',
      'Vérifiez le nom du bénéficiaire affiché à l’écran avant de confirmer avec votre code secret.',
      'Conservez le SMS de confirmation de l’opérateur. Un code à 6 chiffres vous sera transmis après vérification réelle du paiement.',
    ],
  },
  {
    id: 'vodacom',
    name: 'Vodacom M-Pesa',
    shortName: 'M-Pesa',
    logoUrl: '/assets/operators/mpesa.svg',
    logoAlt: 'Logo officiel M-Pesa',
    brandColor: '#39B54A',
    prefixes: ['081', '082', '083'],
    prefixNote: 'Préfixe indicatif Vodacom RDC (modifiable en cas de portabilité du numéro).',
    instructionsConfigured: false,
    crossNetworkNote: `Transfert inter-réseaux : depuis Vodacom M-Pesa, sélectionnez l’option de transfert vers un autre réseau (${BENEFICIARY_NETWORK}).`,
    stepsTemplate: [
      'Ouvrez le menu Vodacom M-Pesa vérifié de votre opérateur (code USSD exact à renseigner après confirmation officielle Vodacom RDC).',
      'Sélectionnez l’option d’envoi d’argent vers un autre réseau (interopérabilité).',
      `Choisissez le réseau destinataire : ${BENEFICIARY_NETWORK}.`,
      `Saisissez le numéro bénéficiaire ${BENEFICIARY_NUMBER} (${BENEFICIARY_NAME}).`,
      'Saisissez le montant exact de votre commande en Francs Congolais (FC).',
      'Vérifiez les détails et les éventuels frais de transfert inter-réseaux avant de confirmer.',
      'Conservez le SMS de confirmation. Un code à 6 chiffres vous sera transmis après vérification réelle du paiement.',
    ],
  },
  {
    id: 'orange',
    name: 'Orange Money',
    shortName: 'Orange',
    logoUrl: '/assets/operators/orange_money.svg',
    logoAlt: 'Logo officiel Orange Money',
    brandColor: '#FF7900',
    prefixes: ['080', '084', '085', '089'],
    prefixNote: 'Préfixe indicatif Orange RDC (le bloc 091 peut être partagé avec Africell).',
    instructionsConfigured: false,
    crossNetworkNote: `Transfert inter-réseaux : depuis Orange Money, sélectionnez l’option de transfert vers un autre réseau (${BENEFICIARY_NETWORK}).`,
    stepsTemplate: [
      'Ouvrez le menu Orange Money vérifié de votre opérateur (code USSD exact à renseigner après confirmation officielle Orange RDC).',
      'Sélectionnez l’option de transfert vers un autre opérateur / portefeuille mobile.',
      `Choisissez le réseau destinataire : ${BENEFICIARY_NETWORK}.`,
      `Saisissez le numéro bénéficiaire ${BENEFICIARY_NUMBER} (${BENEFICIARY_NAME}).`,
      'Saisissez le montant exact de votre commande en Francs Congolais (FC).',
      'Vérifiez les détails et les éventuels frais affichés avant de confirmer.',
      'Conservez le SMS de confirmation. Un code à 6 chiffres vous sera transmis après vérification réelle du paiement.',
    ],
  },
  {
    id: 'africell',
    name: 'Africell Money',
    shortName: 'Africell',
    logoUrl: '/assets/operators/africell.png',
    logoAlt: 'Logo officiel Africell',
    brandColor: '#8B1E6B',
    prefixes: ['090'],
    prefixNote: 'Préfixe indicatif Africell RDC (le bloc 091 est partagé avec Orange et requiert une confirmation manuelle).',
    instructionsConfigured: false,
    crossNetworkNote: `Transfert inter-réseaux : depuis Africell Money (Afrimoney), sélectionnez l’option de transfert vers un autre réseau (${BENEFICIARY_NETWORK}).`,
    stepsTemplate: [
      'Ouvrez le menu Africell Money / Afrimoney vérifié de votre opérateur (code USSD exact à renseigner après confirmation officielle Africell RDC).',
      'Sélectionnez l’option de transfert vers un autre réseau mobile.',
      `Choisissez le réseau destinataire : ${BENEFICIARY_NETWORK}.`,
      `Saisissez le numéro bénéficiaire ${BENEFICIARY_NUMBER} (${BENEFICIARY_NAME}).`,
      'Saisissez le montant exact de votre commande en Francs Congolais (FC).',
      'Vérifiez les détails et les éventuels frais affichés avant de confirmer.',
      'Conservez le SMS de confirmation. Un code à 6 chiffres vous sera transmis après vérification réelle du paiement.',
    ],
  },
];

const ALL_IDS: MobileMoneyOperatorId[] = ['airtel', 'vodacom', 'orange', 'africell'];

/**
 * Mirrors server ARPTC detection:
 * - Prefix 091 is shared/ambiguous between Africell and Orange -> requires user confirmation.
 * - Unlisted valid 0XXXXXXXXX prefixes are flagged 'unknown' -> requires user confirmation.
 * - Even high-confidence prefixes are indicative only because of Mobile Number Portability (MNP).
 */
export function analyzeRdcPrefix(phone: string): OperatorDetectionResult {
  if (!/^0[0-9]{2}/.test(phone)) {
    return {
      detectedOperator: null,
      confidence: 'unknown',
      alternatives: [...ALL_IDS],
      requiresConfirmation: true,
      note: 'Saisissez un numéro valide commençant par 0.',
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
      note: 'Le préfixe 091 est partagé (Africell / Orange). Veuillez confirmer manuellement votre opérateur.',
    };
  }

  return {
    detectedOperator: null,
    confidence: 'unknown',
    alternatives: [...ALL_IDS],
    requiresConfirmation: true,
    note: `Le préfixe ${prefix} ne permet pas d’identifier l’opérateur avec certitude. Sélectionnez-le manuellement.`,
  };
}

export function detectOperatorByPhone(phone: string): OperatorInfo | null {
  const analysis = analyzeRdcPrefix(phone);
  if (!analysis.detectedOperator || analysis.requiresConfirmation) return null;
  return RDC_OPERATORS.find((op) => op.id === analysis.detectedOperator) || null;
}

export function getOperatorById(id: MobileMoneyOperatorId): OperatorInfo {
  return RDC_OPERATORS.find((op) => op.id === id) || RDC_OPERATORS[0];
}
