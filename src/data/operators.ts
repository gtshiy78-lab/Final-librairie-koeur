import type { MobileMoneyOperatorId, OperatorInfo } from '../types/app';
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
    prefixes: ['090', '091'],
    prefixNote: 'Selon les blocs ARPTC, le préfixe 091 peut aussi être rattaché à Orange.',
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

export function detectOperatorByPhone(phone: string): OperatorInfo | null {
  if (!/^0[0-9]{9}$/.test(phone)) return null;
  const prefix = phone.slice(0, 3);
  return RDC_OPERATORS.find((op) => op.prefixes.includes(prefix)) || null;
}

export function getOperatorById(id: MobileMoneyOperatorId): OperatorInfo {
  return RDC_OPERATORS.find((op) => op.id === id) || RDC_OPERATORS[0];
}
