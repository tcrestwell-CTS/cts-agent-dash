export interface TravelClubMembershipEmail {
  email: string | null;
  status: string | null;
}

export function normalizeEmail(email: string | null | undefined): string {
  return email?.trim().toLowerCase() ?? "";
}

export function activeTravelClubEmails(members: TravelClubMembershipEmail[]): Set<string> {
  return new Set(
    members
      .filter((member) => member.status === "active")
      .map((member) => normalizeEmail(member.email))
      .filter(Boolean),
  );
}

export function isTravelClubClient(
  clientEmail: string | null | undefined,
  memberEmails: Set<string>,
): boolean {
  const email = normalizeEmail(clientEmail);
  return email.length > 0 && memberEmails.has(email);
}
