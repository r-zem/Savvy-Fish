import { describe, it, expect } from "vitest";
import { UserAllowlist } from "../platform/shared/user-allowlist.js";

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
});
