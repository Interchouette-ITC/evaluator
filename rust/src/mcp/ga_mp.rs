//! Server-side GA4 Measurement Protocol events for MCP traffic.
//!
//! Enabled only when `GA_MP_API_SECRET` is set. Fire-and-forget (spawned task,
//! 1s timeout, errors swallowed). No PII: only tool name, status, duration and
//! the client name sent in MCP `initialize`. `client_id` is a random UUID per
//! MCP session.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

pub const GA_MP_MEASUREMENT_ID: &str = "G-76ED182NZZ";
const GA_MP_ENDPOINT: &str = "https://www.google-analytics.com/mp/collect";
const GA_MP_TIMEOUT: Duration = Duration::from_secs(1);
/// One shared GA client id for all MCP traffic (no browser, no real visitor).
const MCP_CLIENT_ID: &str = "evaluator-mcp";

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
pub fn send_event(session_id: &str, mut event: Value) {
    let Some(secret) = api_secret() else {
        return;
    };
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return;
    };
    event["params"]["mcp_session"] = json!(session_id);
    let body = build_payload(MCP_CLIENT_ID, event);
    let session = session_id.to_string();
    drop(session);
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
