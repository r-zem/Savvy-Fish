import { describe, it, expect } from "vitest";
import { collectFeedKeys, registrableOf } from "../tools/feed-vetting.js";

// Build-time half of "isKnownLegitDomain > blocklist, NON NÉGOCIABLE": a feed
// entry whose registrable is one of our curated brand domains is never turned
// into a blocklist key (and is reported for review). The runtime guard in the
// engines is the belt; this is the suspenders that keep NEW artifacts clean.
describe("feed vetting (isKnownLegitDomain > blocklist, build-time)", () => {
  it("rejects entries whose registrable is a curated brand domain, keeps the rest", () => {
    const { keys, rejected } = collectFeedKeys([
      "www.google.com", // brands.legit (google.com) -> rejected
      "https://google.com/phish", // same registrable, path form -> rejected
      "bad-host.info", // kept
      "https://evil.test/login", // kept
    ]);
    expect(rejected.map((r) => r.registrable)).toEqual(["google.com", "google.com"]);
    expect(keys.has("bad-host.info")).toBe(true);
    // No google key ever entered the artifact.
    expect([...keys].some((k) => k.includes("google.com"))).toBe(false);
  });

  it("registrableOf extracts the eTLD+1 from a bare host or a full URL", () => {
    expect(registrableOf("www.nokia.com")).toBe("nokia.com");
    expect(registrableOf("https://a.b.example.co.uk/x")).toBe("example.co.uk");
  });
});
