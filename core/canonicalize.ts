// Canonical keys for blocklist membership. We avoid over-blocking by being
// granular: an entry that names a specific path only matches that path, while
// an entry that names a bare host matches every page on it. So a phishing page
// hosted on a compromised-but-legit site blocks that page, not the whole site.

export interface CanonicalKeys {
  /** host + path + query */
  full: string;
  /** host + path */
  hostPath: string;
  /** host (FQDN) */
  host: string;
  /** True when the URL is just a host with no meaningful path. */
  isHostLevel: boolean;
}

export function canonicalKeys(rawUrl: string): CanonicalKeys | null {
  let s = rawUrl.trim();
  if (!/^[a-z]+:\/\//i.test(s)) s = "http://" + s;

  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }

  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const path = u.pathname && u.pathname !== "" ? u.pathname : "/";
  const query = u.search || "";

  return {
    full: host + path + query,
    hostPath: host + path,
    host,
    isHostLevel: path === "/" && query === "",
  };
}

/** Keys to TEST when a user visits a URL (check all three against the filter). */
export function lookupKeys(rawUrl: string): string[] {
  const k = canonicalKeys(rawUrl);
  if (!k) return [];
  return [k.full, k.hostPath, k.host];
}

/** Keys to INSERT for a feed entry (host-level -> host; path-level -> full+hostPath). */
export function insertKeys(rawUrl: string): string[] {
  const k = canonicalKeys(rawUrl);
  if (!k) return [];
  return k.isHostLevel ? [k.host] : [k.full, k.hostPath];
}
