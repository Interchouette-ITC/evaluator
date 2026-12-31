import { createHmac, randomUUID } from "node:crypto";
import type http from "node:http";
import { isIP } from "node:net";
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

/** Known crawlers, automated browsers and uptime monitors. */
export function isAutomatedClient(ua: string | undefined): boolean {
  const s = (ua ?? "").toLowerCase();
  return /bot|crawl|spider|slurp|bingpreview|headless|uptime|pingdom|statuscake|betteruptime|checkly|site24x7|newrelicpinger|datadog|kube-probe|lighthouse/.test(
    s,
  );
}

function normalizeIp(input: string | undefined): string {
  let ip = (input ?? "").trim();
  if (/^::ffff:/i.test(ip) && isIP(ip.slice(7)) === 4) return ip.slice(7);
  if (isIP(ip) === 6) {
    ip = ip.split("%")[0] ?? ip;
    try {
      ip = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
    } catch {
      /* keep the original address */
    }
  }
  return ip || "unknown";
}

/** Render sits behind Cloudflare, which sets cf-connecting-ip. */
export function callerIp(req: http.IncomingMessage): string {
  if (process.env["RENDER"] === "true") {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && isIP(cf.trim())) return normalizeIp(cf);
  }
  return normalizeIp(req.socket?.remoteAddress);
}

/**
 * Pseudonymous caller id, stable for one UTC day. The daily key is derived
 * from the existing secret so Express and the MCP sidecar agree across restarts.
 * The same IP is the same caller for API and MCP; raw IPs are never stored.
 */
export function dailyClientId(
  ip: string,
  secret: string,
  now = Date.now(),
): string {
  const day = Math.floor(now / 86_400_000);
  const salt = createHmac("sha256", secret)
    .update("evaluator-ga4-daily:" + day)
    .digest();
  const b = createHmac("sha256", salt)
    .update("evaluator-ga4-ip:" + normalizeIp(ip))
    .digest()
    .subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x80;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20),
  ].join("-");
}

const SESSION_IDLE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 10_000;
const sessions = new Map<string, { id: number; last: number }>();

/** Reuse a numeric session id until 30 minutes of inactivity. */
export function sessionForClient(clientId: string, now = Date.now()): number {
  const current = sessions.get(clientId);
  sessions.delete(clientId);
  const entry =
    current && now - current.last < SESSION_IDLE_MS
      ? { id: current.id, last: now }
      : { id: Math.floor(now / 1000), last: now };
  sessions.set(clientId, entry);
  if (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest !== undefined) sessions.delete(oldest);
  }
  return entry.id;
}

export const MCP_ANALYTICS_CLIENT_HEADER = "x-evaluator-ga-client-id";

/** Replace any caller-supplied analytics header before proxying to MCP. */
export function forwardMcpAnalyticsId(
  proxyReq: http.ClientRequest,
  req: http.IncomingMessage,
): void {
  proxyReq.removeHeader(MCP_ANALYTICS_CLIENT_HEADER);
  const secret = process.env["GA_MP_API_SECRET"]?.trim();
  if (!secret) return;
  try {
    proxyReq.setHeader(
      MCP_ANALYTICS_CLIENT_HEADER,
      dailyClientId(callerIp(req), secret),
    );
  } catch {
    /* never affect the request */
  }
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

export function buildMpPayload(
  event: MpEvent,
  clientId: string = randomUUID(),
): MpPayload {
  return {
    client_id: clientId,
    non_personalized_ads: true,
    events: [event],
  };
}

/** POST to GA4 MP, non-blocking; never throws. */
export function sendMpEvent(event: MpEvent, clientId?: string): void {
  const secret = process.env["GA_MP_API_SECRET"]?.trim();
  if (!secret) return;
  try {
    const url = `${GA_MP_ENDPOINT}?measurement_id=${GA_MP_MEASUREMENT_ID}&api_secret=${encodeURIComponent(secret)}`;
    const id = clientId ?? randomUUID();
    const sessionEvent: MpEvent = {
      ...event,
      params: { ...event.params, session_id: sessionForClient(id) },
    };
    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(buildMpPayload(sessionEvent, id)),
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
  if (
    !shouldTrackApiRequest(path) ||
    isAutomatedClient(req.get("user-agent") ?? undefined)
  ) {
    next();
    return;
  }
  const started = process.hrtime.bigint();
  let clientId: string;
  try {
    const secret = process.env["GA_MP_API_SECRET"]?.trim() ?? "";
    clientId = dailyClientId(callerIp(req), secret);
  } catch {
    next();
    return;
  }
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
        clientId,
      );
    } catch {
      /* swallow */
    }
  });
  next();
}
