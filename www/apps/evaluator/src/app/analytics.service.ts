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

const GA_MEASUREMENT_ID = "G-76ED182NZZ";
const GA_HOST = "evaluator.interchouette.net";
const CONSENT_STORAGE_KEY = "evaluator.analytics.consent";
const GTAG_SRC = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
const CONSENT_DENIED = {
  analytics_storage: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  ad_personalization: "denied",
  wait_for_update: 500,
} as const;

@Injectable({ providedIn: "root" })
export class AnalyticsService implements EvaluatorAnalytics {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private booted = false;
  private analyticsGranted = false;

  /** Load GA4 on the production host with Consent Mode v2 defaults. */
  init(): void {
    if (!isPlatformBrowser(this.platformId) || !this.isProductionHost()) {
      return;
    }
    if (this.booted) {
      return;
    }
    this.booted = true;
    this.installStub();
    window.gtag?.("consent", "default", { ...CONSENT_DENIED });
    this.applySavedConsent();
    this.ensureScript();
    window.gtag?.("js", new Date());
    window.gtag?.("config", GA_MEASUREMENT_ID, { send_page_view: false });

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
      if (event.key !== null && event.key !== CONSENT_STORAGE_KEY) {
        return;
      }
      this.syncConsentFromStorage();
    };
    window.addEventListener("storage", onStorage);
    this.destroyRef.onDestroy(() =>
      window.removeEventListener("storage", onStorage),
    );
  }

  needsBanner(): boolean {
    return (
      isPlatformBrowser(this.platformId) &&
      this.isProductionHost() &&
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
    window.gtag("event", event, payload);
  }

  private sendPageView(path: string): void {
    const pagePath = path.split("?")[0] || "/";
    this.track("page_view", {
      page_path: pagePath,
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

  private updateConsent(analyticsStorage: "granted" | "denied"): void {
    this.analyticsGranted = analyticsStorage === "granted";
    if (typeof window.gtag !== "function") {
      return;
    }
    window.gtag("consent", "update", { analytics_storage: analyticsStorage });
  }

  private persistConsent(value: "granted" | "denied"): void {
    try {
      this.doc.defaultView?.localStorage.setItem(CONSENT_STORAGE_KEY, value);
    } catch {
      /* private mode */
    }
  }

  private readConsent(): "granted" | "denied" | null {
    try {
      const raw =
        this.doc.defaultView?.localStorage.getItem(CONSENT_STORAGE_KEY);
      if (raw === "granted" || raw === "denied") {
        return raw;
      }
    } catch {
      /* private mode */
    }
    return null;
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

  private isProductionHost(): boolean {
    return this.doc.defaultView?.location.hostname === GA_HOST;
  }
}
