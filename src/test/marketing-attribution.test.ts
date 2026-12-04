import { describe, expect, it } from "vitest";
import { firstCampaignPatch } from "@/lib/marketingAttribution";
import { readFileSync } from "node:fs";

describe("original marketing campaign", () => {
  it("does not replace an original campaign on a repeat submission", () => {
    expect(firstCampaignPatch({ utm_source: "google", utm_medium: "cpc", utm_campaign: "original" }, { utm_source: "email", utm_campaign: "later" })).toEqual({});
  });
  it("fills an unattributed lead from the first supplied campaign", () => {
    expect(firstCampaignPatch({}, { utm_source: "google", utm_medium: "cpc", utm_campaign: "cruise", email: "private" })).toEqual({ utm_source: "google", utm_medium: "cpc", utm_campaign: "cruise" });
  });
  it("keeps frontend and server campaign rules identical", () => {
    expect(readFileSync("src/lib/marketingAttribution.ts", "utf8")).toBe(readFileSync("supabase/functions/_shared/marketing-attribution.ts", "utf8"));
  });
});