import { describe, it, expect } from "vitest";
import { UserAllowlist, parseAllowlistExport } from "../platform/shared/user-allowlist.js";

// No browser storage global in Node: UserAllowlist degrades to a pure in-memory
// allowlist, which is exactly what the eval/tests want. This checks the API
// contract (has/add/remove/list) and case-insensitive matching.
describe("UserAllowlist (in-memory, no browser storage)", () => {
  it("starts empty and add/has/remove/list behave", async () => {
    const al = await UserAllowlist.load();
    expect(al.list()).toEqual([]);
    expect(al.has("example.com")).toBe(false);

    await al.add("example.com");
    expect(al.has("example.com")).toBe(true); // synchronous, correct immediately
    expect(al.list()).toEqual(["example.com"]);

    await al.add("EXAMPLE.com"); // idempotent + case-insensitive
    expect(al.list()).toEqual(["example.com"]);
    expect(al.has("Example.COM")).toBe(true);

    await al.remove("example.com");
    expect(al.has("example.com")).toBe(false);
    expect(al.list()).toEqual([]);
  });

  // Two-tier trust (décision utilisateur 2026-07-05): the override tier also
  // silences the blocklist; ordinary trust does not.
  it("override tier: implies trust, is distinguishable, and remove clears both", async () => {
    const al = await UserAllowlist.load();

    await al.add("trusted.com"); // ordinary trust only
    expect(al.has("trusted.com")).toBe(true);
    expect(al.hasBlocklistOverride("trusted.com")).toBe(false); // NOT a blocklist override

    await al.addOverride("Forced.COM"); // reinforced, case-insensitive
    expect(al.hasBlocklistOverride("forced.com")).toBe(true);
    expect(al.has("forced.com")).toBe(true); // override implies trust
    expect(al.list()).toEqual(["forced.com", "trusted.com"]);

    await al.remove("forced.com"); // removes the override too
    expect(al.has("forced.com")).toBe(false);
    expect(al.hasBlocklistOverride("forced.com")).toBe(false);
    expect(al.list()).toEqual(["trusted.com"]);
  });

  // Popup list tools (export .json / import / clear).
  it("exportData snapshots both tiers; importData merges it back (round-trip)", async () => {
    const src = await UserAllowlist.load();
    await src.add("b.com");
    await src.add("a.com");
    await src.addOverride("forced.com");
    expect(src.exportData()).toEqual({ trusted: ["a.com", "b.com"], overrides: ["forced.com"] });

    const dst = await UserAllowlist.load();
    await dst.add("a.com"); // overlap: merged, not counted as new
    const parsed = parseAllowlistExport(src.exportData());
    expect(parsed).not.toBeNull();
    const added = await dst.importData(parsed!);
    expect(added).toBe(2);
    expect(dst.list()).toEqual(["a.com", "b.com", "forced.com"]);
    expect(dst.hasBlocklistOverride("forced.com")).toBe(true); // tier survives the trip
    expect(dst.hasBlocklistOverride("b.com")).toBe(false);
  });

  it("parseAllowlistExport: lenient on envelope extras, strict on shape, cleans entries", () => {
    expect(
      parseAllowlistExport({
        format: "phishguard-allowlist",
        version: 99,
        exportedAt: "whenever",
        trusted: [" A.com ", "no-dot", 42, "two words.com"],
      }),
    ).toEqual({ trusted: ["a.com"], overrides: [] });
    for (const bad of [null, [], "x", 42, {}, { trusted: "a.com" }]) {
      expect(parseAllowlistExport(bad)).toBeNull();
    }
  });

  it("clear empties both tiers", async () => {
    const al = await UserAllowlist.load();
    await al.add("a.com");
    await al.addOverride("forced.com");
    await al.clear();
    expect(al.list()).toEqual([]);
    expect(al.has("a.com")).toBe(false);
    expect(al.hasBlocklistOverride("forced.com")).toBe(false);
  });
});
