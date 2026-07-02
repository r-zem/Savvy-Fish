import { describe, it, expect } from "vitest";
import { combine, decide, DEFAULT_CONFIG } from "../core/score.js";
import type { Signal } from "../core/types.js";

function sig(severity: number, weight: number, leaked = false): Signal {
  return { engine: "t", kind: "t", severity, weight, detail: "", leaked };
}

describe("combine (noisy-OR)", () => {
  it("is 0 with no signals", () => {
    expect(combine([])).toBe(0);
  });

  it("never exceeds 1 and is monotonic in evidence", () => {
    const one = combine([sig(0.7, 0.6)]);
    const two = combine([sig(0.7, 0.6), sig(0.5, 0.5)]);
    expect(two).toBeGreaterThan(one);
    expect(two).toBeLessThanOrEqual(1);
  });

  it("clamps out-of-range inputs", () => {
    expect(combine([sig(5, 5)])).toBeLessThanOrEqual(1);
    expect(combine([sig(-1, -1)])).toBe(0);
  });
});

describe("decide", () => {
  it("maps scores onto verdict levels", () => {
    expect(decide("u", []).level).toBe("ok");
    expect(decide("u", [sig(0.6, 0.8)]).level).toBe("caution");
    expect(decide("u", [sig(0.99, 0.99)]).level).toBe("block");
  });

  it("propagates the leaked flag", () => {
    expect(decide("u", [sig(0.5, 0.5, true)]).leaked).toBe(true);
    expect(decide("u", [sig(0.5, 0.5, false)]).leaked).toBe(false);
  });

  it("respects custom thresholds", () => {
    const cfg = { ...DEFAULT_CONFIG, blockThreshold: 0.3 };
    expect(decide("u", [sig(0.6, 0.8)], cfg).level).toBe("block");
  });
});
