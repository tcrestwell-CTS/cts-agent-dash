import { describe, expect, it } from "vitest";
import { isVerifiedSenderEmail } from "@/lib/emailSender";

describe("verified email sender settings", () => {
  it("accepts an address on the configured Crestwell domain", () => {
    expect(isVerifiedSenderEmail(" Hello@CrestwellGetaways.com ")).toBe(true);
  });

  it.each([
    "advisor@gmail.com",
    "agent@crestwellgetaways.com.evil.com",
    "not-an-email",
    "",
  ])("rejects an unusable From address: %s", (email) => {
    expect(isVerifiedSenderEmail(email)).toBe(false);
  });
});
