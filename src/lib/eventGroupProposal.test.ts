import { describe, expect, it } from "vitest";
import { eventSelectionTotals, groupEventPackages } from "./eventGroupProposal";

const opt = (group: string, name: string, price: number, sleeps: number, badge?: string) => ({
  id: `${group}-${name}`, category_group: group, category_name: name, price_per_person: price,
  deposit_amount: 200, sleeps_min: sleeps, sleeps_max: sleeps, badge: badge ?? null,
  description: `${group} description`, features: ["Linden Row Inn two nights"],
});

describe("event group proposal", () => {
  it("groups occupancy choices under their ticket level in saved order", () => {
    const pkgs = groupEventPackages([
      opt("General Weekend", "Sharing (2 per room)", 515, 2),
      opt("General Weekend", "Single Traveler", 841, 1),
      opt("VIP Weekend", "Sharing (2 per room)", 565, 2, "Most popular"),
      opt("VIP Weekend", "Single Traveler", 891, 1),
    ]);
    expect(pkgs.map((p) => p.name)).toEqual(["General Weekend", "VIP Weekend"]);
    expect(pkgs[1].badge).toBe("Most popular");
    expect(pkgs[1].options.map((o) => o.price_per_person)).toEqual([565, 891]);
  });

  it("totals a shared room for two guests and a single for one", () => {
    expect(eventSelectionTotals(opt("VIP Weekend", "Sharing (2 per room)", 565, 2))).toEqual({ guests: 2, perPerson: 565, roomTotal: 1130, depositTotal: 400 });
    expect(eventSelectionTotals(opt("VIP Weekend", "Single Traveler", 891, 1))).toEqual({ guests: 1, perPerson: 891, roomTotal: 891, depositTotal: 200 });
  });
});
