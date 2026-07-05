import { describe, it, expect } from "vitest";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPopularDomains, ABUSE_MIN_HOSTS } from "../eval/load-legit.js";

describe("loadPopularDomains", () => {
  it("drops PSL-private wildcard hosts (anyone can own their subdomains)", () => {
    const file = join(mkdtempSync(join(tmpdir(), "pg-")), "tranco.txt");
    writeFileSync(file, "stackexchange.com\nwebflow.io\nblogspot.com\ntranslate.goog\nfandom.com\n");
    const popular = loadPopularDomains(file)!;
    expect(popular.has("stackexchange.com")).toBe(true);
    expect(popular.has("fandom.com")).toBe(true);
    expect(popular.has("webflow.io")).toBe(false);
    expect(popular.has("blogspot.com")).toBe(false);
    expect(popular.has("translate.goog")).toBe(false);
  });

  it("purges hosters with >= ABUSE_MIN_HOSTS phishing hosts in the feed, keeps sporadic abuse", () => {
    const dir = mkdtempSync(join(tmpdir(), "pg-"));
    const tranco = join(dir, "tranco.txt");
    writeFileSync(tranco, "weebly-like.com\ngoogle.com\nstackexchange.com\n");
    // Hébergeur systématiquement abusé (>= seuil) vs géant compromis 2 fois.
    const feed = join(dir, "phishing.txt");
    const abused = Array.from({ length: ABUSE_MIN_HOSTS }, (_, i) => `phish${i}.weebly-like.com`);
    writeFileSync(feed, [...abused, "redirect.google.com", "forms.google.com", "notpopular.tk"].join("\n") + "\n");
    const popular = loadPopularDomains(tranco, feed)!;
    expect(popular.has("weebly-like.com")).toBe(false); // loue ses sous-domaines au phishing
    expect(popular.has("google.com")).toBe(true); // abus sporadique: le travail de la blocklist
    expect(popular.has("stackexchange.com")).toBe(true); // absent du feed
  });
});
