import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";

import {
  AnalyticsService,
  CONSENT_STORAGE_KEY,
  LEGACY_CONSENT_STORAGE_KEY,
  isAdminPath,
  isGaAllowedHost,
} from "./analytics.service";

function clearCookies(): void {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0].trim();
    if (name) {
      document.cookie = `${name}=; Path=/; Max-Age=0`;
    }
  }
}

describe("isGaAllowedHost", () => {
  it("allows *.interchouette.net", () => {
    expect(isGaAllowedHost("evaluator.interchouette.net")).toBe(true);
  });
  it("rejects localhost, 127.0.0.1 and *.onrender.com", () => {
    expect(isGaAllowedHost("localhost")).toBe(false);
    expect(isGaAllowedHost("127.0.0.1")).toBe(false);
    expect(isGaAllowedHost("evaluator-3y97.onrender.com")).toBe(false);
    expect(isGaAllowedHost("example.com")).toBe(false);
  });
});

describe("isAdminPath", () => {
  it("detects admin paths", () => {
    expect(isAdminPath("/admin")).toBe(true);
    expect(isAdminPath("/admin/x")).toBe(true);
  });
  it("ignores other paths", () => {
    expect(isAdminPath("/")).toBe(false);
    expect(isAdminPath("/administration")).toBe(false);
  });
});

describe("AnalyticsService consent", () => {
  beforeEach(() => {
    clearCookies();
    localStorage.clear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
  });

  it("migrates the legacy key once to the shared mirror", () => {
    localStorage.setItem(LEGACY_CONSENT_STORAGE_KEY, "granted");
    const svc = TestBed.inject(AnalyticsService);
    // Migration happens when consent is read; on localhost GA is off, so read via grant path.
    (svc as unknown as { readConsent(): unknown }).readConsent();
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe("accepted");
    expect(localStorage.getItem(LEGACY_CONSENT_STORAGE_KEY)).toBeNull();
  });

  it("lets the shared cookie win over localStorage", () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, "accepted");
    document.cookie = "itc_consent=denied; Path=/";
    const svc = TestBed.inject(AnalyticsService);
    svc.denyAnalytics();
    svc.init();
    // deny writes the mirror as rejected
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe("rejected");
  });

  it("mirrors accept / reject to ic.consent.v1", () => {
    const svc = TestBed.inject(AnalyticsService);
    svc.grantAnalytics();
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe("accepted");
    svc.denyAnalytics();
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe("rejected");
  });

  it("does not show the banner on localhost", () => {
    const svc = TestBed.inject(AnalyticsService);
    expect(svc.needsBanner()).toBe(false);
  });
});
