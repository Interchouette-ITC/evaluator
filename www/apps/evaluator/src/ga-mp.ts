import type { NextFunction, Request, Response } from "express";

/**
 * Server-side GA4 Measurement Protocol events for Evaluator API traffic.
 * Enabled only when GA_MP_API_SECRET is set. Fire-and-forget, 1s timeout,
 * errors swallowed. No PII: no IP, no body, no query string, no full UA.
 */

export const GA_MP_MEASUREMENT_ID = "G-76ED182NZZ";
const GA_MP_ENDPOINT = "https://www.google-analytics.com/mp/collect";
const GA_MP_TIMEOUT_MS = 1000;

export type UaFamily = "bot" | "browser" | "curl" | "sdk" | "other";

export interface MpEvent {
  name: string;
  params: Record<string, string | number>;
}

export interface MpPayload {
  client_id: string;
  non_personalized_ads: true;
  events: MpEvent[];
}

export function mpEnabled(secret = process.env["GA_MP_API_SECRET"]): boolean {
  return typeof secret === "string" && secret.trim().length > 0;
}

/** Coarse UA family; the raw UA string is never sent. */
export function uaFamily(ua: string | undefined): UaFamily {
  const s = (ua ?? "").toLowerCase();
  if (!s) return "other";
  if (/bot|crawl|spider|slurp|bingpreview|headless/.test(s)) return "bot";
  if (s.startsWith("curl/") || s.startsWith("wget/")) return "curl";
  if (
    /^(node|undici|axios|python|go-http-client|okhttp|java|apache-httpclient|got|postmanruntime|insomnia|reqwest|ureq)/.test(
      s,
    ) ||
    /node-fetch|python-requests|python-httpx|aiohttp/.test(s)
  ) {
    return "sdk";
  }
  if (s.startsWith("mozilla/")) return "browser";
  return "other";
}

/** Host of the Referer header only (no path/query), or '' when absent/invalid. */
export function referrerHost(referer: string | undefined): string {
  if (!referer) return "";
  try {
    return new URL(referer).hostname.toLowerCase();
  } catch {
    return "";
  }
}

const STATIC_EXT =
  /\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|txt|xml|webmanifest|wasm)$/i;

/** Templated path: query/hash stripped, numeric / uuid / long hex segments -> :id. */
export function templateRoute(rawPath: string): string {
  const path = (rawPath.split("?")[0] ?? "").split("#")[0] ?? "";
  const parts = path.split("/").map((seg) => {
    if (/^\d+$/.test(seg)) return ":id";
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        seg,
      )
    ) {
      return ":id";
    }
    if (/^[0-9a-f]{16,}$/i.test(seg)) return ":id";
    return seg;
  });
  const out = parts.join("/");
  return out.length > 100 ? out.slice(0, 100) : out || "/";
}

/**
 * True for API traffic handled by the gateway: /api/*, /evaluate*, /db*.
 * Skips health checks, static assets, /mcp (tracked by the MCP sidecar) and
 * SPA page loads (tracked client-side by gtag).
 */
export function shouldTrackApiRequest(pathname: string): boolean {
  const path = pathname.split("?")[0] ?? "";
  if (
    /(^|\/)(health|healthz|healthcheck|ready|readyz|live|livez|ping)(\/|$)/i.test(
      path,
    )
  ) {
    return false;
  }
  if (path === "/evaluate-meta.json") return true;
  if (STATIC_EXT.test(path)) return false;
  if (path === "/mcp" || path.startsWith("/mcp/")) return false;
  return (
    path === "/api" ||
    path.startsWith("/api/") ||
    /^\/evaluate(\/|$|\.)/.test(path) ||
    path === "/db" ||
    path.startsWith("/db/")
  );
}

export function buildApiRequestEvent(input: {
  path: string;
  method: string;
  status: number;
  durationMs: number;
  userAgent?: string;
  referer?: string;
}): MpEvent {
  return {
    name: "api_request",
    params: {
      route: templateRoute(input.path),
      method: input.method.toUpperCase().slice(0, 10),
      status: input.status,
      duration_ms: Math.max(0, Math.round(input.durationMs)),
      ua_family: uaFamily(input.userAgent),
      referrer_host: referrerHost(input.referer),
      engagement_time_msec: 1,
    },
  };
}

/** Visitor id from the gtag `_ga` cookie ("GA1.1.<id>"), else one shared id. */
export function gaClientId(cookie: string | undefined): string {
  return /(?:^|;\s*)_ga=GA\d\.\d\.(\d+\.\d+)/.exec(cookie ?? "")?.[1] ?? "evaluator-api";
}

export function buildMpPayload(
  event: MpEvent,
  clientId = "evaluator-api",
): MpPayload {
  return {
    client_id: clientId,
    non_personalized_ads: true,
    events: [event],
  };
}

/** POST to GA4 MP, non-blocking; never throws. */
export function sendMpEvent(
  event: MpEvent,
  clientId?: string,
): void {
  const secret = process.env["GA_MP_API_SECRET"]?.trim();
  if (!secret) return;
  try {
    const url = `${GA_MP_ENDPOINT}?measurement_id=${GA_MP_MEASUREMENT_ID}&api_secret=${encodeURIComponent(secret)}`;
    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(buildMpPayload(event, clientId)),
      signal: AbortSignal.timeout(GA_MP_TIMEOUT_MS),
    }).catch(() => undefined);
  } catch {
    /* never affect the request */
  }
}

/** Express middleware: records one api_request event when the response finishes. */
export function gaMpApiMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!mpEnabled()) {
    next();
    return;
  }
  const path = req.originalUrl || req.url || "";
  if (!shouldTrackApiRequest(path)) {
    next();
    return;
  }
  const started = process.hrtime.bigint();
  res.once("finish", () => {
    if (res.statusCode === 404) return;
    try {
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      sendMpEvent(
        buildApiRequestEvent({
          path,
          method: req.method,
          status: res.statusCode,
          durationMs,
          userAgent: req.get("user-agent") ?? undefined,
          referer: req.get("referer") ?? req.get("referrer") ?? undefined,
        }),
        gaClientId(req.get("cookie")),
      );
    } catch {
      /* swallow */
    }
  });
  next();
}
