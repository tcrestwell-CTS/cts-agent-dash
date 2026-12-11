import { describe, it, expect } from "vitest";
import { validateReturnTo, validateState } from "@/lib/harborSso";

describe("validateReturnTo", () => {
  it("accepts exact allowlisted origins", () => {
    expect(validateReturnTo("https://harbor.crestwelltravels.com")).toBe("https://harbor.crestwelltravels.com");
    expect(validateReturnTo("https://id-preview--1e774ab5-28cb-4ada-970a-40a652d32fd8.lovable.app"))
      .toBe("https://id-preview--1e774ab5-28cb-4ada-970a-40a652d32fd8.lovable.app");
  });
  it("rejects http", () => expect(validateReturnTo("http://harbor.crestwelltravels.com")).toBeNull());
  it("rejects extra path", () => expect(validateReturnTo("https://harbor.crestwelltravels.com/evil")).toBeNull());
  it("rejects suffix domain trick", () =>
    expect(validateReturnTo("https://harbor.crestwelltravels.com.evil.com")).toBeNull());
  it("rejects other subdomain", () => expect(validateReturnTo("https://x.harbor.crestwelltravels.com")).toBeNull());
  it("rejects userinfo trick", () => {
    expect(validateReturnTo("https://harbor.crestwelltravels.com@evil.com")).toBeNull();
    expect(validateReturnTo("https://user:pw@harbor.crestwelltravels.com")).toBeNull();
  });
  it("rejects garbage", () => {
    expect(validateReturnTo("")).toBeNull();
    expect(validateReturnTo("not a url")).toBeNull();
  });
});

describe("validateState", () => {
  it("accepts 16-128 safe chars", () => {
    expect(validateState("a".repeat(16))).toBe("a".repeat(16));
    expect(validateState("Ab_-9".repeat(25) + "abc")).not.toBeNull();
  });
  it("rejects bad length or chars", () => {
    expect(validateState("a".repeat(15))).toBeNull();
    expect(validateState("a".repeat(129))).toBeNull();
    expect(validateState("a".repeat(16) + "!")).toBeNull();
    expect(validateState(null)).toBeNull();
  });
});
