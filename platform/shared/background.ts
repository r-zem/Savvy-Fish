import type { Engine, Severity, Verdict, VerdictLevel, Allowlist } from "../../core/types.js";
import { evaluateUrl } from "../../core/orchestrate.js";
import { normalize } from "../../core/normalize.js";
import { corroborate, DEFAULT_CONFIG } from "../../core/score.js";
import {
  DOM_SIGNALS_ENGINE,
  sanitizeDomFacts,
  scoreDomSignals,
} from "../../core/engines/dom-signals.js";
import { buildWarningUrl, pickPrimarySignal } from "./warning.js";
import { badgeForVerdict, verdictReason, type BadgeSpec } from "./surface.js";
import {
  ALLOWLIST_EXPORT_FORMAT,
  parseAllowlistExport,
  type AllowlistExportData,
} from "./user-allowlist.js";
import { PAUSE_DURATION_MS } from "./pause.js";

// The browser-agnostic HEART of the background: everything the service worker /
// event page does except talking to the actual `chrome.*` / `browser.*` APIs.
// Same philosophy as user-allowlist.ts: the browser surface is abstracted
// behind a tiny interface (`BrowserAdapter`) so this file is fully unit-tested
// (test/background.test.ts) and both platform entries stay thin, untestable
// glue. THE reference for how it all fits together is platform/README.md —
// read it before adding a feature here.
//
// What the controller owns (all in-memory, all local — nothing ever leaves the
// device): the per-tab Verdict cache, the one-shot "proceed" bypass, and the
// one-shot back-suppression. MV3 may kill the worker at any time and this state
// dies with it; that is SAFE by construction (a re-navigation just re-evaluates)
// and must stay so — do not add state here whose loss would be dangerous.
// Durable state (the user allowlist) lives in storage via UserAllowlist.

/** The slice of browser API the controller needs. Implemented by each platform
 *  entry; faked in tests. All tab navigation goes through here. */
export interface BrowserAdapter {
  /** runtime.getURL — maps an extension-relative path to its full URL. */
  getURL(path: string): string;
  /** Navigate a tab (tabs.update). */
  updateTab(tabId: number, url: string): Promise<void>;
  /** History back (tabs.goBack). MUST reject when there is no history. */
  goBack(tabId: number): Promise<void>;
  /** Close a tab (tabs.remove) — the "back" fallback when goBack is impossible. */
  removeTab(tabId: number): Promise<void>;
  setBadge(tabId: number, spec: BadgeSpec): void;
  clearBadge(tabId: number): void;
  /** The focused tab's id — for messages that carry no sender tab (the popup). */
  activeTabId(): Promise<number | undefined>;
}

/** What the controller needs from the user allowlist (UserAllowlist satisfies
 *  this structurally; tests use a plain in-memory object). Two trust tiers:
 *  `add` (ordinary, suspicion bypass) and `addOverride` (reinforced, also
 *  silences the blocklist — cf. UserAllowlist). */
export interface AllowlistApi extends Allowlist {
  hasBlocklistOverride(registrableDomain: string): boolean;
  list(): string[];
  add(registrableDomain: string): Promise<void>;
  addOverride(registrableDomain: string): Promise<void>;
  remove(registrableDomain: string): Promise<void>;
  exportData(): AllowlistExportData;
  importData(data: AllowlistExportData): Promise<number>;
  clear(): Promise<void>;
}

/** What the controller needs from the temporary pause (PauseState satisfies
 *  this structurally; tests use a plain in-memory object). The deadline lives
 *  in storage via PauseState — durable, unlike the controller's own state. */
export interface PauseApi {
  /** Pause deadline (ms epoch), 0 when inactive or expired. */
  pausedUntil(): number;
  /** Start/restart a PAUSE_DURATION_MS pause; returns the new deadline. */
  pause(): Promise<number>;
  /** Early resume. */
  resume(): Promise<void>;
}

/** Response to `phishguard:pause` / `phishguard:pause-state`. `durationMs`
 *  echoes PAUSE_DURATION_MS so the popup labels its button ("… (1 h)") from
 *  the single constant in shared/pause.ts — never hardcoded UI-side. */
export interface PauseInfo {
  until: number;
  durationMs: number;
}

/** The full UI ↔ background message contract (single source of truth — the
 *  senders are ui/warning.js, ui/banner.js, ui/popup.js; see platform/README.md). */
export type PhishguardMessage =
  | { type: "phishguard:back" }
  | { type: "phishguard:proceed"; url: string }
  | { type: "phishguard:allowlist-add"; domain: string; url?: string }
  | { type: "phishguard:allowlist-override-add"; domain: string; url?: string }
  | { type: "phishguard:allowlist-remove"; domain: string }
  | { type: "phishguard:allowlist-list" }
  | { type: "phishguard:allowlist-export" }
  | { type: "phishguard:allowlist-import"; data: unknown }
  | { type: "phishguard:allowlist-clear" }
  | { type: "phishguard:get-state" }
  | { type: "phishguard:dom-facts"; url: string; facts: unknown }
  | { type: "phishguard:check-url"; url: string }
  | { type: "phishguard:pause" }
  | { type: "phishguard:pause-clear" }
  | { type: "phishguard:pause-state" };

/** Response to `phishguard:get-state` (rendered by ui/popup.js and ui/banner.js). */
export interface TabState {
  level: VerdictLevel;
  reason: string;
  domain: string;
  allowlisted: boolean;
  /**
   * True when the background wants the page's DOM facts (suggestion #1): the
   * verdict already cleared the privacy gate (score ≥ gate, not blocked, not
   * allowlisted) and no DOM corroboration happened yet. ui/banner.js is the
   * only consumer: it collects the two structural facts and sends
   * `phishguard:dom-facts` back. Absent on the ordinary clean page — normal
   * browsing is NEVER probed.
   */
  wantDomFacts?: boolean;
}

/** Response to `phishguard:check-url` (the popup's check-an-address bar). The
 *  strings are French (like everything the background renders) — the popup
 *  translates them at display time via PGI18N.reason. `detail`/`engine` let the
 *  popup surface the primary signal's specifics (e.g. the ML percentile). */
export type UrlCheckResult =
  | { level: "invalid" }
  | { level: VerdictLevel; domain: string; reason: string; detail: string; engine: string };

/**
 * Turn the popup's free-text input into an evaluable http(s) URL, or null.
 * Schemeless input gets https:// prepended ("paypal.com" is the natural way to
 * type it); any explicit non-web scheme is rejected, as is anything the URL
 * parser refuses or a hostname without a dot (nothing to evaluate there).
 */
function checkCandidateUrl(raw: string): string | null {
  const input = raw.trim();
  if (!input) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`;
  if (!/^https?:\/\//i.test(withScheme)) return null;
  try {
    const url = new URL(withScheme);
    return url.hostname.includes(".") ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Guard on every URL a MESSAGE asks the controller to navigate to (`proceed`,
 * `allowlist-add`, `allowlist-override-add`). The interstitial is the intended
 * sender, but the controller must never hand tabs.update() a scheme it has not
 * vetted: `javascript:` / `data:` would run in the tab with the target page's
 * authority. The extension only ever navigates to the web.
 */
function isNavigableUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw) return false;
  try {
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export interface ControllerDeps {
  engines: Engine[];
  allowlist: AllowlistApi;
  adapter: BrowserAdapter;
  /** Familiar-domain fast path (P3): popular registrables skip the suspicion
   *  engines in evaluateUrl. Same set the lookalike engine gets (EngineDeps). */
  popularDomains?: Set<string>;
  /** Temporary pause (popup button, shared/pause.ts). Absent (eval, most
   *  tests): never paused, and the pause messages answer undefined. */
  pause?: PauseApi;
}

export class BackgroundController {
  private readonly engines: Engine[];
  private readonly allowlist: AllowlistApi;
  private readonly adapter: BrowserAdapter;
  private readonly popularDomains?: Set<string>;
  private readonly pause?: PauseApi;

  /** Last verdict per tab — feeds the badge, the popup and the banner. */
  private readonly verdicts = new Map<number, Verdict>();
  /** One-shot "continue anyway" bypass: tab -> exact URL allowed through once.
   *  Never persisted — unlike the allowlist, it does not survive the session. */
  private readonly proceedBypass = new Map<number, string>();
  /** One-shot back-suppression: tab -> blocked URL we are navigating AWAY from.
   *  Chrome-only in practice: tabs.update cannot replace the history entry, so
   *  after a block the history is [prev, phish, warning] and "back" lands on
   *  phish again — this flag turns that re-commit into a second goBack instead
   *  of a redirect loop. On Firefox the blocking redirect replaced the phish
   *  entry, so the flag simply never matches. */
  private readonly backSuppress = new Map<number, string>();

  constructor(deps: ControllerDeps) {
    this.engines = deps.engines;
    this.allowlist = deps.allowlist;
    this.adapter = deps.adapter;
    this.popularDomains = deps.popularDomains;
    this.pause = deps.pause;
  }

  /**
   * Called by the platform entry on each MAIN-FRAME navigation (Chrome:
   * webNavigation.onCommitted; Firefox: blocking webRequest.onHeadersReceived).
   * Returns the warning-page URL to load on a `block` verdict, else null. WHO
   * performs the redirect is the entry's business (tabs.update vs redirectUrl)
   * — that is the only per-platform difference in the whole flow.
   */
  async onNavigation(tabId: number, url: string): Promise<string | null> {
    // Our own pages (the interstitial): not a navigation to judge, and the
    // tab's verdict/badge must survive it (the popup still explains the block).
    if (url.startsWith(this.adapter.getURL(""))) return null;

    // Non-web schemes (chrome://, about:, file:) — nothing to evaluate.
    if (!/^https?:\/\//i.test(url)) {
      this.verdicts.delete(tabId);
      this.adapter.clearBadge(tabId);
      return null;
    }

    // "Back to safety" in progress: the blocked page re-committed from history
    // (Chrome, see backSuppress above) — step back once more, never re-warn.
    if (this.backSuppress.get(tabId) === url) {
      this.backSuppress.delete(tabId);
      await this.leaveTab(tabId);
      return null;
    }
    this.backSuppress.delete(tabId); // any other navigation voids the one-shot

    // Temporary pause (popup button): the user suspended the WHOLE protection —
    // blocklist included, unlike the ordinary allowlist: the pause replaces
    // uninstalling, and it is time-bounded (PAUSE_DURATION_MS) with automatic
    // resume — no timer, the deadline is simply checked here on each
    // navigation. Badge cleared: "nothing checked" must not read as "nothing
    // found". The popup's check-url stays live (explicit user request).
    if (this.pause && this.pause.pausedUntil() > 0) {
      this.verdicts.delete(tabId);
      this.adapter.clearBadge(tabId);
      return null;
    }

    const verdict = await evaluateUrl(url, this.engines, undefined, this.allowlist, this.popularDomains);
    this.verdicts.set(tabId, verdict);
    this.adapter.setBadge(tabId, badgeForVerdict(verdict.level));

    if (verdict.level !== "block") return null;

    // One-shot "continue anyway": honest badge (set above, red), no re-warning.
    if (this.proceedBypass.get(tabId) === url) {
      this.proceedBypass.delete(tabId);
      return null;
    }

    return buildWarningUrl(this.adapter.getURL("ui/warning.html"), verdict);
  }

  /**
   * Called by the platform entry for every runtime message. `senderTabId` is
   * the tab the message came from (warning page, banner content script) —
   * absent for the popup, which acts on the active tab.
   */
  async onMessage(message: unknown, senderTabId?: number): Promise<unknown> {
    const msg = message as PhishguardMessage;
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return undefined;

    switch (msg.type) {
      case "phishguard:get-state": {
        const tabId = senderTabId ?? (await this.adapter.activeTabId());
        return this.stateFor(tabId);
      }

      case "phishguard:dom-facts": {
        // Faits DOM relevés par ui/banner.js SUR DEMANDE (TabState.wantDomFacts
        // — jamais sur une page ordinaire). Ils CORROBORENT le verdict du tab :
        // le noisy-OR ne peut que monter, jamais dégrader. Si le renfort
        // franchit le seuil block, on redirige vers l'interstitiel (même
        // mécanique tabs.update que le chemin Chrome). Réponse = TabState
        // frais : la bannière rend l'état FINAL, pas celui d'avant les faits.
        if (senderTabId === undefined) return undefined;
        const verdict = this.verdicts.get(senderTabId);
        const paused = this.pause !== undefined && this.pause.pausedUntil() > 0;
        if (
          !paused &&
          verdict &&
          typeof msg.url === "string" &&
          msg.url === verdict.url && // message périmé (le tab a navigué) : ignoré
          this.wantsDomFacts(verdict)
        ) {
          const facts = sanitizeDomFacts(msg.facts);
          const signals = facts ? scoreDomSignals(normalize(verdict.url), facts) : [];
          if (signals.length > 0) {
            const updated = corroborate(verdict, signals);
            this.verdicts.set(senderTabId, updated);
            this.adapter.setBadge(senderTabId, badgeForVerdict(updated.level));
            if (updated.level === "block") {
              await this.adapter.updateTab(
                senderTabId,
                buildWarningUrl(this.adapter.getURL("ui/warning.html"), updated),
              );
            }
          }
        }
        return this.stateFor(senderTabId);
      }

      case "phishguard:allowlist-list":
        return this.allowlist.list();

      case "phishguard:allowlist-add": {
        if (typeof msg.domain !== "string" || !msg.domain) return undefined;
        await this.allowlist.add(msg.domain);
        // Warning-page flow: proceed to the target after trusting the domain.
        // No bypass needed — the allowlist now silences the suspicion engines;
        // a blocklist hit would STILL block (asymmetry), which is correct.
        if (isNavigableUrl(msg.url) && senderTabId !== undefined) {
          await this.adapter.updateTab(senderTabId, msg.url);
        }
        return true;
      }

      case "phishguard:allowlist-override-add": {
        // Reinforced trust: force through a BLOCKLIST match (behind the extra
        // interstitial friction) and silence it durably. Unlike allowlist-add,
        // this exempts the certainty engines too, so re-navigation passes.
        if (typeof msg.domain !== "string" || !msg.domain) return undefined;
        await this.allowlist.addOverride(msg.domain);
        if (isNavigableUrl(msg.url) && senderTabId !== undefined) {
          await this.adapter.updateTab(senderTabId, msg.url);
        }
        return true;
      }

      case "phishguard:allowlist-remove": {
        if (typeof msg.domain !== "string" || !msg.domain) return undefined;
        await this.allowlist.remove(msg.domain);
        return true;
      }

      case "phishguard:allowlist-export":
        // Popup download: snapshot of BOTH trust tiers plus a self-describing
        // envelope. The popup writes it to disk as-is (JSON.stringify).
        return {
          format: ALLOWLIST_EXPORT_FORMAT,
          version: 1,
          exportedAt: new Date().toISOString(),
          ...this.allowlist.exportData(),
        };

      case "phishguard:allowlist-import": {
        // Popup restore: `data` is the parsed JSON of a user-picked file —
        // unknown until proven an export. Malformed -> undefined (the popup
        // says "invalid file"); valid -> MERGE (never removes) and report how
        // many domains were new.
        const parsed = parseAllowlistExport(msg.data);
        if (!parsed) return undefined;
        return { added: await this.allowlist.importData(parsed) };
      }

      case "phishguard:allowlist-clear":
        // Empty both tiers. The confirmation lives in the popup (inline
        // two-step — a native confirm() is unreliable in popups).
        await this.allowlist.clear();
        return true;

      case "phishguard:proceed": {
        if (!isNavigableUrl(msg.url) || senderTabId === undefined) return undefined;
        this.proceedBypass.set(senderTabId, msg.url);
        await this.adapter.updateTab(senderTabId, msg.url);
        return true;
      }

      case "phishguard:check-url": {
        // Popup check bar: evaluate a TYPED address before the user visits it.
        // Same pipeline as a navigation (allowlist + P3 fast path + engines) so
        // the answer matches what browsing there would do — but NO side effects:
        // no verdict cache, no badge, no redirect. Everything stays local.
        if (typeof msg.url !== "string") return undefined;
        const candidate = checkCandidateUrl(msg.url);
        if (!candidate) return { level: "invalid" } satisfies UrlCheckResult;
        const verdict = await evaluateUrl(candidate, this.engines, undefined, this.allowlist, this.popularDomains);
        const primary = pickPrimarySignal(verdict.signals);
        return {
          level: verdict.level,
          domain: normalize(candidate).registrableDomain,
          reason: verdictReason(verdict),
          detail: primary?.detail ?? "",
          engine: primary?.engine ?? "",
        } satisfies UrlCheckResult;
      }

      case "phishguard:pause": {
        // Popup pause button: suspend everything for PAUSE_DURATION_MS. The
        // deadline is persisted by PauseState (storage) — it survives the MV3
        // worker. Takes effect on SUBSEQUENT navigations (same lossy stance as
        // setSeverity: already-cached verdicts/badges keep their level).
        if (!this.pause) return undefined;
        return { until: await this.pause.pause(), durationMs: PAUSE_DURATION_MS } satisfies PauseInfo;
      }

      case "phishguard:pause-clear":
        // Early resume (the same popup button while paused).
        if (!this.pause) return undefined;
        await this.pause.resume();
        return true;

      case "phishguard:pause-state":
        if (!this.pause) return undefined;
        return { until: this.pause.pausedUntil(), durationMs: PAUSE_DURATION_MS } satisfies PauseInfo;

      case "phishguard:back": {
        if (senderTabId === undefined) return undefined;
        // Arm the suppression with the URL we blocked in this tab, then go back.
        const blocked = this.verdicts.get(senderTabId)?.url;
        if (blocked) this.backSuppress.set(senderTabId, blocked);
        await this.leaveTab(senderTabId);
        return true;
      }

      default:
        return undefined; // unknown message: not ours to answer
    }
  }

  /**
   * User severity (popup setting, relayed by platform/shared/severity.ts):
   * forwarded to every engine that opts in (Engine.setSeverity — today the ML
   * engine). Applies to SUBSEQUENT navigations only: cached verdicts/badges
   * keep the level they were computed at, a re-navigation re-evaluates — same
   * "in-memory state is safely lossy" stance as the rest of the controller.
   */
  setSeverity(severity: Severity): void {
    for (const engine of this.engines) engine.setSeverity?.(severity);
  }

  /** Platform entry hook: forget everything about a closed tab. */
  onTabRemoved(tabId: number): void {
    this.verdicts.delete(tabId);
    this.proceedBypass.delete(tabId);
    this.backSuppress.delete(tabId);
  }

  /** goBack, falling back to closing the tab (no history = tab opened directly
   *  on the blocked page — closing it IS the safe exit). */
  private async leaveTab(tabId: number): Promise<void> {
    try {
      await this.adapter.goBack(tabId);
    } catch {
      await this.adapter.removeTab(tabId);
    }
  }

  private stateFor(tabId: number | undefined): TabState {
    const verdict = tabId !== undefined ? this.verdicts.get(tabId) : undefined;
    if (!verdict) return { level: "ok", reason: "", domain: "", allowlisted: false };
    const domain = normalize(verdict.url).registrableDomain;
    const state: TabState = {
      level: verdict.level,
      reason: verdictReason(verdict),
      domain,
      allowlisted: domain ? this.allowlist.has(domain) : false,
    };
    if (!state.allowlisted && this.wantsDomFacts(verdict)) state.wantDomFacts = true;
    return state;
  }

  /**
   * Le sondage DOM (suggestion #1) n'est demandé — et ses faits acceptés — que
   * lorsque la suspicion a DÉJÀ passé la porte privacy et que rien n'est encore
   * corroboré : jamais sur la navigation ordinaire, jamais deux fois (le filtre
   * sur DOM_SIGNALS_ENGINE rend le message idempotent — un doublon regonflerait
   * le noisy-OR), jamais sur un domaine que l'utilisateur a approuvé.
   */
  private wantsDomFacts(verdict: Verdict): boolean {
    return (
      verdict.level !== "block" &&
      verdict.score >= DEFAULT_CONFIG.gateThreshold &&
      verdict.userAllowlisted !== true &&
      !this.allowlist.has(normalize(verdict.url).registrableDomain) &&
      !verdict.signals.some((s) => s.engine === DOM_SIGNALS_ENGINE)
    );
  }
}
