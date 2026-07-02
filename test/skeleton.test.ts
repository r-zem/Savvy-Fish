import { describe, it, expect } from "vitest";
import { skeleton, fold, punycodeToUnicode } from "../core/skeleton.js";

describe("punycode decode", () => {
  it("decodes IDN labels to Unicode", () => {
    expect(punycodeToUnicode("xn--mnchen-3ya")).toBe("münchen");
    expect(punycodeToUnicode("xn--pypal-4ve.com")).toBe("pаypal.com");
  });
  it("leaves ASCII labels untouched", () => {
    expect(punycodeToUnicode("paypal.com")).toBe("paypal.com");
  });
});

describe("skeleton folding", () => {
  it("folds digit and visual substitutions to letters", () => {
    expect(fold("paypa1")).toBe("paypal");
    expect(fold("g00gle")).toBe("google");
  });
  it("folds multi-character visual confusions", () => {
    expect(fold("rncrosoft")).toBe("mcrosoft");
  });
  it("folds Cyrillic homoglyphs via the full pipeline", () => {
    expect(skeleton("xn--pypal-4ve.com")).toBe("paypal.com");
    expect(skeleton("xn--80ak6aa92e.com")).toBe("apple.com");
  });
  it("strips diacritics without inventing brand collisions", () => {
    expect(skeleton("xn--mnchen-3ya")).toBe("munchen");
  });
});
