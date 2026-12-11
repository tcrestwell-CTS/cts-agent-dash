import { describe, it, expect } from "vitest";
import { validateHarborReturnTo, buildHarborRedirect } from "@/lib/harborSso";

describe("harbor sso return_to", () => {
  it("accepts Harbor addresses", () => {
    expect(validateHarborReturnTo("https://harbor.crestwelltravels.com")).toBe("https://harbor.crestwelltravels.com");
    expect(validateHarborReturnTo("https://crestwell-agent-harbor.lovable.app/x")).toBe("https://crestwell-agent-harbor.lovable.app");
  });
  it("rejects other sites", () => {
    expect(validateHarborReturnTo("https://evil.com")).toBeNull();
    expect(validateHarborReturnTo("https://harbor.crestwelltravels.com.evil.com")).toBeNull();
    expect(validateHarborReturnTo("http://harbor.crestwelltravels.com")).toBeNull();
    expect(validateHarborReturnTo(null)).toBeNull();
  });
  it("builds the redirect with the same state", () => {
    const u = buildHarborRedirect("https://harbor.crestwelltravels.com", { access_token: "a", refresh_token: "r", expires_at: 5 }, "s1");
    expect(u).toBe("https://harbor.crestwelltravels.com/auth/sso#access_token=a&refresh_token=r&expires_at=5&state=s1");
  });
});
