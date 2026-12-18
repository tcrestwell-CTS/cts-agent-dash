import { describe, expect, it } from "vitest";
import { activeTravelClubEmails, isTravelClubClient } from "@/lib/travelClub";

describe("Travel Club client matching", () => {
  it("matches active members by email without case or whitespace differences", () => {
    const members = activeTravelClubEmails([
      { email: " Regina@ACWG.net ", status: "active" },
      { email: "former@example.com", status: "cancelled" },
    ]);

    expect(isTravelClubClient("regina@acwg.net", members)).toBe(true);
    expect(isTravelClubClient("FORMER@example.com", members)).toBe(false);
    expect(isTravelClubClient(null, members)).toBe(false);
  });
});
