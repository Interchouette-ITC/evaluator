import { DOCUMENT, isPlatformBrowser } from "@angular/common";
import { DestroyRef, inject, Injectable, PLATFORM_ID } from "@angular/core";
import { NavigationEnd, Router } from "@angular/router";
import {
  AnalyticsParams,
  EvaluatorAnalytics,
} from "@evaluator/shared-services";
import { filter } from "rxjs/operators";

declare global {
  interface Window {
    dataLayer: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export type ConsentValue = "granted" | "denied";

/** Evaluator's own GA4 property (kept, so its history is preserved). */
export const GA_MEASUREMENT_ID = "G-76ED182NZZ";
export const GA_SITE_SECTION = "evaluator";
export const GA_COOKIE_DOMAIN = "interchouette.net";

/** Shared consent cookie across *.interchouette.net. */
export const CONSENT_COOKIE_NAME = "itc_consent";
export const CONSENT_COOKIE_DOMAIN = ".interchouette.net";
/** Shared localStorage mirror (values 'accepted' / 'rejected'). */
export const CONSENT_STORAGE_KEY = "ic.consent.v1";
/** Legacy Evaluator-only key, migrated once to the shared cookie + mirror. */
export const LEGACY_CONSENT_STORAGE_KEY = "evaluator.analytics.consent";

const GTAG_SRC = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
const CONSENT_DENIED = {
  analytics_storage: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  ad_personalization: "denied",
} as const;
const CONSENT_GRANTED = {
  analytics_storage: "granted",
  ad_storage: "granted",
  ad_user_data: "granted",
  ad_personalization: "granted",
} as const;

/** GA only on *.interchouette.net; never localhost, 127.0.0.1 or *.onrender.com. */
export function isGaAllowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".onrender.com")
  ) {
    return false;
  }
  return host.endsWith(".interchouette.net");
}

/** True for /admin paths. */
export function isAdminPath(pathname: string): boolean {
  return /(^|\/)admin(\/|$)/i.test(pathname);
}

@Injectable({ providedIn: "root" })
export class AnalyticsService implements EvaluatorAnalytics {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private booted = false;
  private analyticsGranted = false;
  private lastPageView: string | null = null;

  /** Load GA4 on *.interchouette.net with Consent Mode v2 defaults. */
  init(): void {
    if (
      !isPlatformBrowser(this.platformId) ||
      !this.isGaHost() ||
      this.isAdmin()
    ) {
      return;
    }
    if (this.booted) {
      return;
    }
    this.booted = true;
    this.installStub();
    window.gtag?.("consent", "default", {
      ...CONSENT_DENIED,
      wait_for_update: 500,
    });
    this.applySavedConsent();
    this.ensureScript();
    window.gtag?.("js", new Date());
    window.gtag?.("config", GA_MEASUREMENT_ID, {
      send_page_view: false,
      cookie_domain: GA_COOKIE_DOMAIN,
      site_section: GA_SITE_SECTION,
    });

    if (this.router.navigated) {
      this.sendPageView(this.router.url);
    }
    const sub = this.router.events
      .pipe(
        filter(
          (event): event is NavigationEnd => event instanceof NavigationEnd,
        ),
      )
      .subscribe((event) => {
        this.sendPageView(event.urlAfterRedirects);
      });
    this.destroyRef.onDestroy(() => sub.unsubscribe());

    const onStorage = (event: StorageEvent) => {
      if (
        event.key !== null &&
        event.key !== CONSENT_STORAGE_KEY &&
        event.key !== LEGACY_CONSENT_STORAGE_KEY
      ) {
        return;
      }
      this.syncConsentFromStorage();
    };
    window.addEventListener("storage", onStorage);
    this.destroyRef.onDestroy(() =>
      window.removeEventListener("storage", onStorage),
    );
  }

  /** Banner only where GA is enabled and no choice exists yet (shared or legacy). */
  needsBanner(): boolean {
    return (
      isPlatformBrowser(this.platformId) &&
      this.isGaHost() &&
      !this.isAdmin() &&
      this.readConsent() === null
    );
  }

  grantAnalytics(): void {
    this.persistConsent("granted");
    this.updateConsent("granted");
  }

  denyAnalytics(): void {
    this.persistConsent("denied");
    this.updateConsent("denied");
  }

  track(event: string, params?: AnalyticsParams): void {
    if (!this.booted || typeof window.gtag !== "function") {
      return;
    }
    const payload = { ...(params ?? {}) };
    if (!this.analyticsGranted) {
      delete payload["target_host"];
    }
    window.gtag("event", event, { site_section: GA_SITE_SECTION, ...payload });
  }

  private sendPageView(path: string): void {
    if (this.isAdmin() || isAdminPath(path.split("?")[0] || "/")) {
      return;
    }
    const pagePath = path.split("?")[0] || "/";
    if (this.lastPageView === path) {
      return;
    }
    this.lastPageView = path;
    this.track("page_view", {
      page_path: pagePath,
      page_location: this.doc.defaultView?.location.href ?? "",
      page_title: this.doc.title,
    });
  }

  private applySavedConsent(): void {
    const stored = this.readConsent();
    if (stored) {
      this.updateConsent(stored);
    }
  }

  private syncConsentFromStorage(): void {
    const stored = this.readConsent();
    this.updateConsent(stored ?? "denied");
  }

  private updateConsent(value: ConsentValue): void {
    this.analyticsGranted = value === "granted";
    if (typeof window.gtag !== "function") {
      return;
    }
    window.gtag(
      "consent",
      "update",
      value === "granted" ? { ...CONSENT_GRANTED } : { ...CONSENT_DENIED },
    );
  }

  /** Writes the shared cookie + ic.consent.v1 mirror. */
  private persistConsent(value: ConsentValue): void {
    this.writeCookie(value);
    this.storeLocal(value);
  }

  /**
   * Shared cookie wins over the shared localStorage mirror. If neither exists,
   * a legacy 'evaluator.analytics.consent' value is migrated once.
   */
  private readConsent(): ConsentValue | null {
    const cookie = this.readCookie();
    if (cookie) {
      if (this.readLocal() !== cookie) {
        this.storeLocal(cookie);
      }
      return cookie;
    }
    const local = this.readLocal();
    if (local) {
      return local;
    }
    const legacy = this.readLegacy();
    if (legacy) {
      this.persistConsent(legacy);
      this.removeLegacy();
      return legacy;
    }
    return null;
  }

  private readCookie(): ConsentValue | null {
    const parts = (this.doc.cookie ?? "").split(";");
    let value: ConsentValue | null = null;
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed.startsWith(`${CONSENT_COOKIE_NAME}=`)) {
        continue;
      }
      const candidate = trimmed.slice(CONSENT_COOKIE_NAME.length + 1);
      if (candidate === "granted" || candidate === "denied") {
        value = candidate;
      }
    }
    return value;
  }

  private writeCookie(value: ConsentValue): void {
    // Drop a stale host-only cookie so the shared one is unambiguous.
    this.doc.cookie = `${CONSENT_COOKIE_NAME}=; Path=/; Max-Age=0`;
    this.doc.cookie = `${CONSENT_COOKIE_NAME}=${value}; Domain=${CONSENT_COOKIE_DOMAIN}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
  }

  private readLocal(): ConsentValue | null {
    try {
      const raw =
        this.doc.defaultView?.localStorage.getItem(CONSENT_STORAGE_KEY);
      if (raw === "accepted" || raw === "granted") {
        return "granted";
      }
      if (raw === "rejected" || raw === "denied") {
        return "denied";
      }
    } catch {
      /* storage unavailable */
    }
    return null;
  }

  private storeLocal(value: ConsentValue): void {
    try {
      this.doc.defaultView?.localStorage.setItem(
        CONSENT_STORAGE_KEY,
        value === "granted" ? "accepted" : "rejected",
      );
    } catch {
      /* storage unavailable */
    }
  }

  private readLegacy(): ConsentValue | null {
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(
        LEGACY_CONSENT_STORAGE_KEY,
      );
      if (raw === "granted" || raw === "denied") {
        return raw;
      }
    } catch {
      /* private mode */
    }
    return null;
  }

  private removeLegacy(): void {
    try {
      this.doc.defaultView?.localStorage.removeItem(LEGACY_CONSENT_STORAGE_KEY);
    } catch {
      /* private mode */
    }
  }

  private installStub(): void {
    window.dataLayer = window.dataLayer ?? [];
    if (typeof window.gtag === "function") {
      return;
    }
    // Official gtag stub: dataLayer expects the Arguments object.
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer.push(arguments);
    };
  }

  private ensureScript(): void {
    if (this.doc.head.querySelector(`script[src="${GTAG_SRC}"]`)) {
      return;
    }
    const script = this.doc.createElement("script");
    script.async = true;
    script.src = GTAG_SRC;
    this.doc.head.appendChild(script);
  }

  private isGaHost(): boolean {
    return isGaAllowedHost(this.doc.defaultView?.location.hostname ?? "");
  }

  private isAdmin(): boolean {
    return isAdminPath(this.doc.defaultView?.location.pathname ?? "");
  }
}
