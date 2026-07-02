import { parse } from "tldts";
import type { NormalizedTarget } from "./types.js";
import { skeleton } from "./skeleton.js";

/**
 * Turn a raw URL (or bare hostname) into the shared NormalizedTarget, using a
 * real Public Suffix List for registrable-domain extraction and the confusable
 * skeleton for the visual form.
 */
export function normalize(rawUrl: string): NormalizedTarget {
  let urlStr = rawUrl;
  // Tolerate bare hostnames stored in the eval set.
  if (!/^[a-z]+:\/\//i.test(urlStr)) urlStr = "http://" + urlStr;

  let hostname = "";
  try {
    hostname = new URL(urlStr).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    hostname = rawUrl.toLowerCase();
  }

  const parsed = parse(urlStr);
  const labels = hostname.split(".");
  const isPunycode = labels.some((l) => l.startsWith("xn--"));

  return {
    rawUrl,
    hostname,
    registrableDomain: parsed.domain ?? hostname,
    registrableLabel: parsed.domainWithoutSuffix ?? hostname,
    subdomain: parsed.subdomain ?? "",
    publicSuffix: parsed.publicSuffix ?? "",
    labels,
    isPunycode,
    skeleton: skeleton(hostname),
  };
}
