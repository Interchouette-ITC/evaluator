import {
  buildApiRequestEvent,
  dailyClientId,
  isAutomatedClient,
  sessionForClient,
  buildMpPayload,
  mpEnabled,
  referrerHost,
  shouldTrackApiRequest,
  templateRoute,
  uaFamily,
} from "./ga-mp";

describe("GA MP event builder", () => {
  it("templates routes without ids or query strings", () => {
    expect(templateRoute("/api/functions?x=1")).toBe("/api/functions");
    expect(templateRoute("/api/items/42")).toBe("/api/items/:id");
    expect(templateRoute("/api/x/123e4567-e89b-12d3-a456-426614174000/y")).toBe(
      "/api/x/:id/y",
    );
    expect(templateRoute("/api/h/0123456789abcdef0123")).toBe("/api/h/:id");
  });

  it("classifies UA families without keeping the UA", () => {
    expect(uaFamily("curl/8.5.0")).toBe("curl");
    expect(uaFamily("Googlebot/2.1")).toBe("bot");
    expect(uaFamily("Mozilla/5.0 (X11; Linux x86_64) Chrome/120")).toBe(
      "browser",
    );
    expect(uaFamily("python-requests/2.31")).toBe("sdk");
    expect(uaFamily("node")).toBe("sdk");
    expect(uaFamily(undefined)).toBe("other");
    expect(uaFamily("custom-client")).toBe("other");
  });

  it("keeps only the referrer host", () => {
    expect(referrerHost("https://Example.com/a?b=c")).toBe("example.com");
    expect(referrerHost("not a url")).toBe("");
    expect(referrerHost(undefined)).toBe("");
  });

  it("tracks API routes and skips health, static, mcp and SPA pages", () => {
    expect(shouldTrackApiRequest("/api/functions")).toBe(true);
    expect(shouldTrackApiRequest("/evaluate?url=x")).toBe(true);
    expect(shouldTrackApiRequest("/evaluate-meta.json")).toBe(true);
    expect(shouldTrackApiRequest("/api/health")).toBe(false);
    expect(shouldTrackApiRequest("/main-ABC.js")).toBe(false);
    expect(shouldTrackApiRequest("/mcp")).toBe(false);
    expect(shouldTrackApiRequest("/")).toBe(false);
  });

  it("builds an api_request event with no PII", () => {
    const ev = buildApiRequestEvent({
      path: "/api/functions?secret=1",
      method: "get",
      status: 200,
      durationMs: 12.6,
      userAgent: "curl/8.5.0",
      referer: "https://evaluator.interchouette.net/?q=1",
    });
    expect(ev.name).toBe("api_request");
    expect(ev.params).toMatchObject({
      route: "/api/functions",
      method: "GET",
      status: 200,
      duration_ms: 13,
      ua_family: "curl",
      referrer_host: "evaluator.interchouette.net",
    });
    expect(JSON.stringify(ev)).not.toContain("secret=1");
    expect(JSON.stringify(ev)).not.toContain("curl/8.5.0");
  });

  it("builds a non-personalized payload with a random client_id", () => {
    const p = buildMpPayload({ name: "api_request", params: {} });
    expect(p.non_personalized_ads).toBe(true);
    expect(p.client_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(p.events).toHaveLength(1);
  });

  it("is disabled when GA_MP_API_SECRET is unset", () => {
    expect(mpEnabled(undefined)).toBe(false);
    expect(mpEnabled("")).toBe(false);
    expect(mpEnabled("abc")).toBe(true);
  });
});

describe("GA MP caller identity and filtering", () => {
  it("uses a stable daily caller id that rotates by UTC day", () => {
    const a = dailyClientId("192.0.2.1", "test-secret", 100_000);
    expect(a).toBe(dailyClientId("::ffff:192.0.2.1", "test-secret", 200_000));
    expect(a).toBe("afaf5314-aa43-8a86-9561-e5ad5c7a5dbb");
    expect(a).not.toBe(dailyClientId("192.0.2.2", "test-secret", 100_000));
    expect(a).not.toBe(dailyClientId("192.0.2.1", "test-secret", 86_400_000));
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toContain("192.0.2.1");
  });

  it("starts a new session after 30 minutes of inactivity", () => {
    expect(sessionForClient("test-caller", 100_000)).toBe(100);
    expect(sessionForClient("test-caller", 200_000)).toBe(100);
    expect(sessionForClient("test-caller", 2_000_000)).toBe(2000);
  });

  it("detects bots and monitors but keeps regular API clients", () => {
    expect(isAutomatedClient("Googlebot/2.1")).toBe(true);
    expect(isAutomatedClient("UptimeRobot/2.0")).toBe(true);
    expect(isAutomatedClient("curl/8.5.0")).toBe(false);
    expect(isAutomatedClient("python-requests/2.31")).toBe(false);
    expect(isAutomatedClient(undefined)).toBe(false);
  });
});
