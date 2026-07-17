// Seed evaluation set.
//
// IMPORTANT: the "phishing" rows are SYNTHETIC lookalikes invented for testing
// — they are not real, live malicious URLs. Phase 2 will plug in real labeled
// feeds (train/data/phishing.txt for positives, Tranco top list for negatives).
//
// Punycode entries are real IDN encodings:
//   xn--pypal-4ve   = pаypal  (Cyrillic а)   -> homoglyph of paypal
//   xn--80ak6aa92e  = аррӏе   (Cyrillic)      -> homoglyph of apple
//   xn--mnchen-3ya  = münchen (legit German)  -> must NOT be flagged

export interface LabeledUrl {
  url: string;
  label: "phishing" | "legit";
  note?: string;
}

export const DATASET: LabeledUrl[] = [
  // --- phishing (synthetic) ---
  { url: "https://microsoft-account-verify.com/login", label: "phishing", note: "combosquat (brand + affixes)" },
  { url: "https://secure-paypal.com/", label: "phishing", note: "combosquat" },
  { url: "https://appleid-login.com/", label: "phishing", note: "brand glued to affix + affix sibling" },
  { url: "https://amazon-prize-winner.com/", label: "phishing", note: "combosquat (brand + lure)" },
  { url: "https://netflix-billing-update.com/", label: "phishing", note: "combosquat" },
  { url: "https://paypa1-secure-login.com/", label: "phishing", note: "1->l visual squat (Phase 1 target)" },
  { url: "https://rncrosoft.com/", label: "phishing", note: "rn->m homoglyph (Phase 1 target)" },
  { url: "https://gogle.com/", label: "phishing", note: "deletion typo" },
  { url: "https://googel.com/", label: "phishing", note: "transposition typo" },
  { url: "https://xn--pypal-4ve.com/", label: "phishing", note: "Cyrillic homoglyph of paypal" },
  { url: "https://xn--80ak6aa92e.com/", label: "phishing", note: "Cyrillic homoglyph of apple" },
  { url: "https://paypal.com.account-verify.ru/", label: "phishing", note: "brand in subdomain of unrelated domain" },

  // --- phishing caught by the BLOCKLIST, not the lookalike engine (no brand squat) ---
  { url: "https://account-security-check.info/verify", label: "phishing", note: "host-level feed match" },
  { url: "https://boutiquelocale.fr/wp-content/paypal/login.php", label: "phishing", note: "path-level feed match (brand only in path)" },
  { url: "http://198.51.100.23/secure/login", label: "phishing", note: "IP-host feed match" },

  // --- phishing the DETERMINISTIC engine misses (edit distance 2, no affix) — ML target ---
  { url: "https://peypol.com/", label: "phishing", note: "paypal at edit distance 2" },
  { url: "https://miicrosof.com/", label: "phishing", note: "microsoft at edit distance 2" },
  { url: "https://neflixx.com/", label: "phishing", note: "netflix at edit distance 2" },

  // --- legit (real, well-known) ---
  { url: "https://google.com/", label: "legit" },
  { url: "https://wikipedia.org/", label: "legit" },
  { url: "https://github.com/", label: "legit" },
  { url: "https://paypal.com/", label: "legit", note: "exact brand, must not be flagged" },
  { url: "https://microsoft.com/", label: "legit" },
  { url: "https://apple.com/", label: "legit" },
  { url: "https://amazon.com/", label: "legit" },
  { url: "https://mozilla.org/", label: "legit" },
  { url: "https://accounts.google.com/signin", label: "legit", note: "legit brand subdomain, must not be flagged" },
  { url: "https://xn--mnchen-3ya.de/", label: "legit", note: "legit IDN (münchen.de), must not be flagged" },
  { url: "https://cherry-orchard-tours.com/", label: "legit", note: "benign hyphenated name — must not be flagged (no brand conflict)" },
  { url: "https://boutiquelocale.fr/", label: "legit", note: "root of a host with a path-level blocklist entry — must NOT be over-blocked" },
];
