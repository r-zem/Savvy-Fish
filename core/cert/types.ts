// The certificate engine is split in two:
//   - a CertSource *fetches* facts about a hostname's certificate. It differs
//     by platform (CT logs on Chrome = network = leak; getSecurityInfo on
//     Firefox = local = no leak).
//   - scoreCert() turns those facts into signals. Shared, pure, testable.

export interface CertFacts {
  hostname: string;
  /** Age in days of the currently-serving / most recent certificate. */
  currentCertAgeDays?: number;
  /** Days since the domain's first-ever certificate appeared in CT. */
  firstSeenDays?: number;
  issuer?: string;
  /** Free domain-validated cert (weak signal on its own). */
  isFreeDV?: boolean;
  /** Number of SAN entries on the cert. */
  sanCount?: number;
  /** Distinct unrelated domains sharing this exact certificate. */
  reusedDomainCount?: number;
  /** Firefox-local only: cert does not match the visited domain. */
  domainMismatch?: boolean;
  /** Firefox-local only: issuer/chain not trusted. */
  untrustedIssuer?: boolean;
}

export interface CertSource {
  readonly name: string;
  /** Worst case: does fetching from this source send data off-device? */
  readonly mayLeakData: boolean;
  fetch(hostname: string): Promise<CertFacts | null>;
}

/** Default source: knows nothing, leaks nothing. Used when none is injected. */
export const NullCertSource: CertSource = {
  name: "none",
  mayLeakData: false,
  async fetch() {
    return null;
  },
};
