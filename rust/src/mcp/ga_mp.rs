//! Server-side GA4 Measurement Protocol events for MCP traffic.
//!
//! Enabled only when `GA_MP_API_SECRET` is set. Fire-and-forget (spawned task,
//! 1s timeout, errors swallowed). No PII: only tool name, status, duration and
//! the client name sent in MCP `initialize`. HTTP `client_id` is a daily
//! keyed hash of the caller's IP; stdio uses one random UUID per process.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

pub const GA_MP_MEASUREMENT_ID: &str = "G-76ED182NZZ";
const GA_MP_ENDPOINT: &str = "https://www.google-analytics.com/mp/collect";
const GA_MP_TIMEOUT: Duration = Duration::from_secs(1);

/// Per-session analytics state (random id + client name from initialize).
#[derive(Clone, Debug)]
pub struct McpAnalytics {
    pub session_id: String,
    pub client_name: Option<String>,
}

impl Default for McpAnalytics {
    fn default() -> Self {
        Self {
            session_id: random_uuid(),
            client_name: None,
        }
    }
}

pub fn api_secret() -> Option<String> {
    std::env::var("GA_MP_API_SECRET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn random_uuid() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        let n = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        b[..16].copy_from_slice(&n.to_le_bytes());
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: Vec<String> = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}{}{}{}-{}{}-{}{}-{}{}-{}{}{}{}{}{}",
        h[0],
        h[1],
        h[2],
        h[3],
        h[4],
        h[5],
        h[6],
        h[7],
        h[8],
        h[9],
        h[10],
        h[11],
        h[12],
        h[13],
        h[14],
        h[15]
    )
}

fn truncate(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// `mcp_session_start` event payload.
pub fn build_session_start(client_name: Option<&str>) -> Value {
    let mut params = json!({ "engagement_time_msec": 1 });
    if let Some(name) = client_name.filter(|n| !n.trim().is_empty()) {
        params["client_name"] = json!(truncate(name.trim(), 64));
    }
    json!({ "name": "mcp_session_start", "params": params })
}

/// `mcp_tool_call` event payload.
pub fn build_tool_call(
    tool_name: &str,
    status: &str,
    duration_ms: u64,
    client_name: Option<&str>,
) -> Value {
    let mut params = json!({
        "tool_name": truncate(tool_name, 64),
        "status": if status == "ok" { "ok" } else { "error" },
        "duration_ms": duration_ms,
        "engagement_time_msec": 1,
    });
    if let Some(name) = client_name.filter(|n| !n.trim().is_empty()) {
        params["client_name"] = json!(truncate(name.trim(), 64));
    }
    json!({ "name": "mcp_tool_call", "params": params })
}

pub fn build_payload(session_id: &str, event: Value) -> Value {
    json!({
        "client_id": session_id,
        "non_personalized_ads": true,
        "events": [event],
    })
}

/// Sends one event in the background. Does nothing when the secret is unset.
pub fn send_event(session_id: &str, event: Value) {
    let Some(secret) = api_secret() else {
        return;
    };
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let mut event = event;
    event["params"]["session_id"] = json!(session_for_client(session_id));
    let body = build_payload(session_id, event);
    handle.spawn(async move {
        let client = match reqwest::Client::builder().timeout(GA_MP_TIMEOUT).build() {
            Ok(c) => c,
            Err(_) => return,
        };
        let _ = client
            .post(GA_MP_ENDPOINT)
            .query(&[
                ("measurement_id", GA_MP_MEASUREMENT_ID),
                ("api_secret", secret.as_str()),
            ])
            .json(&body)
            .send()
            .await;
    });
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn normalize_ip(ip: std::net::IpAddr) -> String {
    match ip {
        std::net::IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => v6.to_string(),
        },
        v4 => v4.to_string(),
    }
}

/// Same daily pseudonymous identifier as the Express gateway.
pub fn daily_client_id(ip: &str, secret: &str, now: u64) -> String {
    use ring::hmac;
    let day = now / 86_400;
    let root = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let salt = hmac::sign(&root, format!("evaluator-ga4-daily:{day}").as_bytes());
    let key = hmac::Key::new(hmac::HMAC_SHA256, salt.as_ref());
    let digest = hmac::sign(&key, format!("evaluator-ga4-ip:{ip}").as_bytes());
    let mut b = [0u8; 16];
    b.copy_from_slice(&digest.as_ref()[..16]);
    b[6] = (b[6] & 0x0f) | 0x80;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
}

fn valid_client_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_digit() || (b'a'..=b'f').contains(&c)
            }
        })
}

pub fn is_automated_client(ua: Option<&str>) -> bool {
    let s = ua.unwrap_or("").to_lowercase();
    [
        "bot",
        "crawl",
        "spider",
        "slurp",
        "bingpreview",
        "headless",
        "uptime",
        "pingdom",
        "statuscake",
        "betteruptime",
        "checkly",
        "site24x7",
        "newrelicpinger",
        "datadog",
        "kube-probe",
        "lighthouse",
    ]
    .iter()
    .any(|pattern| s.contains(pattern))
}

pub struct Caller {
    pub client_id: String,
    pub automated: bool,
}

/// Resolve analytics identity without retaining the caller's IP address.
pub fn caller(
    context: &rmcp::service::RequestContext<rmcp::RoleServer>,
    fallback: &str,
    client_name: Option<&str>,
) -> Caller {
    let parts = context.extensions.get::<axum::http::request::Parts>();
    let test_client = client_name.is_some_and(|n| n == "grokbot-ga-test");
    let Some(parts) = parts else {
        return Caller {
            client_id: fallback.to_string(),
            automated: test_client,
        };
    };
    let header = |name: &str| parts.headers.get(name).and_then(|v| v.to_str().ok());
    let automated = test_client || is_automated_client(header("user-agent"));
    let Some(secret) = api_secret() else {
        return Caller {
            client_id: fallback.to_string(),
            automated,
        };
    };

    let peer = parts
        .extensions
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|c| c.0.ip());
    let peer_loopback = peer.is_some_and(|ip| {
        normalize_ip(ip)
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
    });

    let forwarded = if peer_loopback {
        header("x-evaluator-ga-client-id").filter(|id| valid_client_id(id))
    } else {
        None
    };
    if let Some(id) = forwarded {
        return Caller {
            client_id: id.to_string(),
            automated,
        };
    }

    let render_ip = if std::env::var("RENDER").as_deref() == Ok("true") {
        header("cf-connecting-ip").and_then(|v| v.trim().parse::<std::net::IpAddr>().ok())
    } else {
        None
    };
    let client_id = match render_ip.or(peer) {
        Some(ip) => daily_client_id(&normalize_ip(ip), &secret, now_secs()),
        None => fallback.to_string(),
    };
    Caller {
        client_id,
        automated,
    }
}

type Sessions = std::collections::HashMap<String, (u64, u64)>;
static SESSIONS: std::sync::OnceLock<std::sync::Mutex<Sessions>> = std::sync::OnceLock::new();
const SESSION_IDLE_SECS: u64 = 30 * 60;
const MAX_SESSIONS: usize = 10_000;

fn session_in(sessions: &mut Sessions, client_id: &str, now: u64) -> u64 {
    if !sessions.contains_key(client_id) && sessions.len() >= MAX_SESSIONS {
        sessions.retain(|_, (_, last)| now.saturating_sub(*last) < SESSION_IDLE_SECS);
        if sessions.len() >= MAX_SESSIONS {
            let oldest = sessions
                .iter()
                .min_by_key(|(_, (_, last))| *last)
                .map(|(id, _)| id.clone());
            if let Some(id) = oldest {
                sessions.remove(&id);
            }
        }
    }
    let entry = sessions.entry(client_id.to_string()).or_insert((now, now));
    if now.saturating_sub(entry.1) >= SESSION_IDLE_SECS {
        entry.0 = now;
    }
    entry.1 = now;
    entry.0
}

fn session_for_client(client_id: &str) -> u64 {
    let mut sessions = SESSIONS
        .get_or_init(|| std::sync::Mutex::new(Sessions::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    session_in(&mut sessions, client_id, now_secs())
}

pub type SharedAnalytics = Arc<std::sync::Mutex<McpAnalytics>>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_call_event_shape() {
        let ev = build_tool_call("evaluate", "ok", 42, Some("claude"));
        assert_eq!(ev["name"], "mcp_tool_call");
        assert_eq!(ev["params"]["tool_name"], "evaluate");
        assert_eq!(ev["params"]["status"], "ok");
        assert_eq!(ev["params"]["duration_ms"], 42);
        assert_eq!(ev["params"]["client_name"], "claude");
        let err = build_tool_call("batch", "weird", 1, None);
        assert_eq!(err["params"]["status"], "error");
        assert!(err["params"].get("client_name").is_none());
    }

    #[test]
    fn session_start_event_shape() {
        let ev = build_session_start(Some("cursor"));
        assert_eq!(ev["name"], "mcp_session_start");
        assert_eq!(ev["params"]["client_name"], "cursor");
    }

    #[test]
    fn daily_ids_are_stable_and_rotate() {
        let a = daily_client_id("192.0.2.1", "test-secret", 100);
        assert_eq!(a, daily_client_id("192.0.2.1", "test-secret", 200));
        assert_ne!(a, daily_client_id("192.0.2.2", "test-secret", 100));
        assert_ne!(a, daily_client_id("192.0.2.1", "test-secret", 86_400));
        assert!(valid_client_id(&a));
        // Same expected values as the Express gateway tests.
        assert_eq!(a, "afaf5314-aa43-8a86-9561-e5ad5c7a5dbb");
        assert!(!a.contains("192.0.2.1"));
    }

    #[test]
    fn sessions_expire_after_inactivity() {
        let mut sessions = Sessions::new();
        assert_eq!(session_in(&mut sessions, "a", 100), 100);
        assert_eq!(session_in(&mut sessions, "a", 200), 100);
        assert_eq!(session_in(&mut sessions, "a", 2000), 2000);
    }

    #[test]
    fn payload_is_non_personalized_and_uuid_v4() {
        let id = random_uuid();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        let p = build_payload(&id, build_session_start(None));
        assert_eq!(p["client_id"], id);
        assert_eq!(p["non_personalized_ads"], true);
        assert_eq!(p["events"].as_array().unwrap().len(), 1);
    }
}
