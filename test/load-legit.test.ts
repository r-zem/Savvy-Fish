import { describe, it, expect } from "vitest";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPopularDomains } from "../eval/load-legit.js";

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
});
