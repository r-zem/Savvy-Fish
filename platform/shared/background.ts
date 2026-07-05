import type { Engine, Verdict, VerdictLevel, Allowlist } from "../../core/types.js";
import { evaluateUrl } from "../../core/orchestrate.js";
import { normalize } from "../../core/normalize.js";
import { buildWarningUrl } from "./warning.js";
import { badgeForVerdict, verdictReason, type BadgeSpec } from "./surface.js";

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
 *  this structurally; tests use a plain in-memory object). */
export interface AllowlistApi extends Allowlist {
  list(): string[];
  add(registrableDomain: string): Promise<void>;
  remove(registrableDomain: string): Promise<void>;
}

/** The full UI ↔ background message contract (single source of truth — the
 *  senders are ui/warning.js, ui/banner.js, ui/popup.js; see platform/README.md). */
export type PhishguardMessage =
  | { type: "phishguard:back" }
  | { type: "phishguard:proceed"; url: string }
  | { type: "phishguard:allowlist-add"; domain: string; url?: string }
  | { type: "phishguard:allowlist-remove"; domain: string }
  | { type: "phishguard:allowlist-list" }
  | { type: "phishguard:get-state" };

/** Response to `phishguard:get-state` (rendered by ui/popup.js and ui/banner.js). */
export interface TabState {
  level: VerdictLevel;
  reason: string;
  domain: string;
  allowlisted: boolean;
}

export interface ControllerDeps {
  engines: Engine[];
  allowlist: AllowlistApi;
  adapter: BrowserAdapter;
  /** Familiar-domain fast path (P3): popular registrables skip the suspicion
   *  engines in evaluateUrl. Same set the lookalike engine gets (EngineDeps). */
  popularDomains?: Set<string>;
}

export class BackgroundController {
  private readonly engines: Engine[];
  private readonly allowlist: AllowlistApi;
  private readonly adapter: BrowserAdapter;
  private readonly popularDomains?: Set<string>;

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

      case "phishguard:allowlist-list":
        return this.allowlist.list();

      case "phishguard:allowlist-add": {
        if (typeof msg.domain !== "string" || !msg.domain) return undefined;
        await this.allowlist.add(msg.domain);
        // Warning-page flow: proceed to the target after trusting the domain.
        // No bypass needed — the allowlist now silences the suspicion engines;
        // a blocklist hit would STILL block (asymmetry), which is correct.
        if (typeof msg.url === "string" && msg.url && senderTabId !== undefined) {
          await this.adapter.updateTab(senderTabId, msg.url);
        }
        return true;
      }

      case "phishguard:allowlist-remove": {
        if (typeof msg.domain !== "string" || !msg.domain) return undefined;
        await this.allowlist.remove(msg.domain);
        return true;
      }

      case "phishguard:proceed": {
        if (typeof msg.url !== "string" || !msg.url || senderTabId === undefined) return undefined;
        this.proceedBypass.set(senderTabId, msg.url);
        await this.adapter.updateTab(senderTabId, msg.url);
        return true;
      }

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
    return {
      level: verdict.level,
      reason: verdictReason(verdict),
      domain,
      allowlisted: domain ? this.allowlist.has(domain) : false,
    };
  }
}
