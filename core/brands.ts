// Protected brands plus the lexicons the lookalike engine uses to tell a
// deceptive combosquat ("secure-paypal", "amazon-prize-winner") from an
// innocent brand-word coincidence ("apple-orchard-tours").
//
// Phase 1 seeds these by hand; Phase 4 grows the brand set from the Tranco top
// list and learns the lexicons from data.

import { fold } from "./skeleton.js";

export interface Brand {
  /** Canonical keyword, e.g. "paypal". */
  keyword: string;
  /** Pre-folded skeleton of the keyword, for fast comparison. */
  skeleton: string;
  /** Legitimate registrable domains that must NEVER be flagged. */
  legit: string[];
}

const RAW_BRANDS: Omit<Brand, "skeleton">[] = [
  { keyword: "paypal", legit: ["paypal.com"] },
  { keyword: "microsoft", legit: ["microsoft.com"] },
  { keyword: "apple", legit: ["apple.com"] },
  { keyword: "amazon", legit: ["amazon.com"] },
  { keyword: "google", legit: ["google.com"] },
  { keyword: "netflix", legit: ["netflix.com"] },
  { keyword: "facebook", legit: ["facebook.com"] },

  { keyword: "linkedin", legit: ["linkedin.com"] },
  { keyword: "dropbox", legit: ["dropbox.com"] },
  { keyword: "whatsapp", legit: ["whatsapp.com", "whatsapp.net"] },
  { keyword: "tesla", legit: ["tesla.com"] },
  { keyword: "youtube", legit: ["youtube.com"] },

  { keyword: "dhl", legit: ["dhl.com"] },
  { keyword: "irs", legit: ["irs.gov"] },
  { keyword: "verizon", legit: ["verizon.com"] },
  { keyword: "mitsubishi ufj nicos", legit: ["nicos.co.jp"] },
  { keyword: "adobe", legit: ["adobe.com"] },
  { keyword: "wells fargo", legit: ["wellsfargo.com"] },
  { keyword: "ebay", legit: ["ebay.com"] },
  { keyword: "swiss post", legit: ["post.ch"] },
  { keyword: "naver", legit: ["naver.com"] },
  { keyword: "instagram", legit: ["instagram.com"] },
  { keyword: "rakuten", legit: ["rakuten.com"] },
  { keyword: "east japan railway", legit: ["jreast.co.jp"] },
  { keyword: "american express", legit: ["americanexpress.com"] },
  { keyword: "kddi", legit: ["kddi.com"] },
  { keyword: "office 365", legit: ["office.com", "microsoft.com"] },
  { keyword: "chase", legit: ["chase.com"] },
  { keyword: "optus", legit: ["optus.com.au"] },
  { keyword: "coinbase", legit: ["coinbase.com"] },
  { keyword: "bradesco", legit: ["bradesco.com.br"] },
  { keyword: "caixa", legit: ["caixa.gov.br"] },
  { keyword: "jcb", legit: ["jcb.co.jp"] },
  { keyword: "hsbc", legit: ["hsbc.com"] },
  { keyword: "sumitomo mitsui", legit: ["smbc.co.jp"] },
  { keyword: "nubank", legit: ["nubank.com.br"] },
  { keyword: "bank millennium", legit: ["bankmillennium.pl"] },
  { keyword: "national police agency japan", legit: ["npa.go.jp"] },
  { keyword: "allegro", legit: ["allegro.pl"] },
  { keyword: "inpost", legit: ["inpost.pl"] },
  { keyword: "correos", legit: ["correos.com"] },
  { keyword: "fedex", legit: ["fedex.com"] },
  { keyword: "alphabet", legit: ["google.com", "abc.xyz"] },
  { keyword: "bank of america", legit: ["bankofamerica.com"] },
  { keyword: "dpd", legit: ["dpd.com"] },
  { keyword: "itau", legit: ["itau.com.br"] },
  { keyword: "steam", legit: ["steampowered.com"] },
  { keyword: "swisscom", legit: ["swisscom.ch"] },
  { keyword: "lexisnexis", legit: ["lexisnexis.com"] },
];

export const PROTECTED_BRANDS: Brand[] = RAW_BRANDS.map((b) => ({
  ...b,
  skeleton: fold(b.keyword),
}));

const LEGIT_DOMAINS = new Set(PROTECTED_BRANDS.flatMap((b) => b.legit));

export function isKnownLegitDomain(registrableDomain: string): boolean {
  return LEGIT_DOMAINS.has(registrableDomain);
}

// Security/action words that, next to a brand, signal credential phishing.
export const AFFIX_TOKENS = new Set([
  "login", "signin", "secure", "security", "verify", "verification",
  "account", "accounts", "update", "billing", "support", "confirm", "alert",
  "service", "services", "pay", "payment", "online", "web", "mail", "help",
  "recovery", "unlock", "id", "auth", "portal", "access", "wallet", "signin", "signup"
]);

// Greed/lure words used in prize and giveaway scams.
export const LURE_TOKENS = new Set([
  "prize", "winner", "win", "free", "gift", "reward", "rewards", "claim",
  "bonus", "congratulations", "voucher", "giveaway", "offer", "promo",
]);

export function isSuspiciousToken(token: string): boolean {
  return AFFIX_TOKENS.has(token) || LURE_TOKENS.has(token);
}
