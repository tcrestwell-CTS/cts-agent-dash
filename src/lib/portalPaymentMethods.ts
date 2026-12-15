export interface CardPaymentSetting {
  allow_card_payment?: boolean | null;
}

/** Direct card checkout is opt-out; CC Auth and Affirm remain available when it is off. */
export function allowsDirectCardPayment(subject?: CardPaymentSetting | null): boolean {
  return subject?.allow_card_payment !== false;
}
