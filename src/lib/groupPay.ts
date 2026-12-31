// Display helpers for the public group pay page. The amount charged is always
// worked out again on the server from the saved page settings.
export function groupPayTotalCents(pricePerPersonCents: number, people: number): number {
  return pricePerPersonCents * people;
}

export function isValidGroupPayEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
