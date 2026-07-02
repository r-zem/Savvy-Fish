import type { Verdict } from "../core/types.js";
import type { LabeledUrl } from "./dataset.js";

export interface Metrics {
  total: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  /** False-positive rate among legit sites. */
  fpr: number;
  accuracy: number;
  /** Privacy budget: how many URLs caused any data to leave the device. */
  leaks: number;
  /** The privacy quantity that matters: leaks on LEGIT sites only. */
  leaksOnLegit: number;
  legitTotal: number;
}

/** A URL is "flagged" if the verdict is anything other than "ok". */
export function isFlagged(v: Verdict): boolean {
  return v.level !== "ok";
}

export function computeMetrics(
  rows: { item: LabeledUrl; verdict: Verdict }[],
): Metrics {
  let tp = 0, fp = 0, tn = 0, fn = 0, leaks = 0, leaksOnLegit = 0, legitTotal = 0;

  for (const { item, verdict } of rows) {
    const flagged = isFlagged(verdict);
    const positive = item.label === "phishing";
    if (positive && flagged) tp++;
    else if (positive && !flagged) fn++;
    else if (!positive && flagged) fp++;
    else tn++;
    if (verdict.leaked) leaks++;
    if (!positive) {
      legitTotal++;
      if (verdict.leaked) leaksOnLegit++;
    }
  }

  const precision = safeDiv(tp, tp + fp);
  const recall = safeDiv(tp, tp + fn);
  const f1 = safeDiv(2 * precision * recall, precision + recall);
  const fpr = safeDiv(fp, fp + tn);
  const accuracy = safeDiv(tp + tn, rows.length);

  return { total: rows.length, tp, fp, tn, fn, precision, recall, f1, fpr, accuracy, leaks, leaksOnLegit, legitTotal };
}

function safeDiv(a: number, b: number): number {
  return b === 0 ? 0 : a / b;
}
