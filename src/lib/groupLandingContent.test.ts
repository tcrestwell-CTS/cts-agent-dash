import { describe, expect, it } from "vitest";
import { mergeGroupLandingContent } from "./groupLandingContent";

describe("landing editor content", () => {
  it("keeps the custom layout and its settings while saving edited fields", () => {
    const proposal_config = { proposal_type: "event_group_v1", hotel: { name: "Linden Row Inn" } };
    const saved = { proposal_config, inclusions: ["Old inclusion"], signup_enabled: false, other_setting: "keep" };
    const result = mergeGroupLandingContent(saved, { inclusions: ["Two nights"], signup_enabled: false });
    expect(result).toEqual({ proposal_config, inclusions: ["Two nights"], signup_enabled: false, other_setting: "keep" });
    expect(saved.inclusions).toEqual(["Old inclusion"]);
  });

  it("also saves standard pages without existing content", () => {
    expect(mergeGroupLandingContent(null, { inclusions: [] })).toEqual({ inclusions: [] });
  });
});