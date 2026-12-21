//! Pure logic for Confidential Reciprocal Tester Matching.
//! Adapted from Terminal 3 agent-vault-starter (Apache-2.0; see NOTICE).

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;

use serde::{Deserialize, Serialize};

pub const MAP_TAIL: &str = "tester_v1";
pub const SCHEMA: &str = "tester.v1";
pub const COOLDOWN_SECS: u64 = 300;

pub const CATEGORIES: &[&str] = &[
    "triage-agent", "support-agent", "research-agent", "ops-agent", "coding-agent", "other",
];
pub const TAGS: &[&str] = &[
    "bug-reporting", "prompt-injection", "tool-use", "hallucination", "latency", "cost",
    "reliability", "multi-agent", "retrieval", "guardrails", "eval-design", "ux-feedback",
    "api-integration", "docs-clarity", "security-review", "test-automation",
];
pub const LANGUAGES: &[&str] = &[
    "en", "id", "ms", "zh", "ja", "ko", "es", "fr", "de", "pt", "ar", "hi",
];
pub const TIMEZONES: &[&str] = &[
    "UTC-8", "UTC-5", "UTC+0", "UTC+1", "UTC+3", "UTC+7", "UTC+8",
];
pub const AVAILABILITY: &[&str] = &["weekdays", "weekends", "evenings"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileInput {
    pub schema: String,
    pub demo_url: String,
    pub category: String,
    pub feedback_tags: Vec<String>,
    pub skill_tags: Vec<String>,
    pub languages: Vec<String>,
    pub timezone_bucket: String,
    pub availability: Vec<String>,
    pub contact_ciphertext: String,
    pub contact_public_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredProfile {
    pub profile: ProfileInput,
    pub updated_at: u64,
    #[serde(default)]
    pub last_checks: BTreeMap<String, u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MatchRecord {
    pub a: String,
    pub b: String,
    pub created_at: u64,
    pub consent_a: bool,
    pub consent_b: bool,
    pub attest_a: bool,
    pub attest_b: bool,
    #[serde(default)]
    pub completed_at: u64,
    #[serde(default)]
    pub share_a: bool,
    #[serde(default)]
    pub share_b: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MatchCheckInput { pub candidate_did: String }

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MatchIdInput { pub match_id: String }

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShareInput {
    pub match_id: String,
    pub recipient_did: String,
    pub ciphertext: String,
}

pub fn is_valid_did(s: &str) -> bool {
    let Some(hexpart) = s.strip_prefix("did:t3n:") else { return false };
    hexpart.len() == 40 && hexpart.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn parse_did_bytes(s: &str) -> Option<Vec<u8>> {
    if !is_valid_did(s) { return None; }
    hex::decode(&s["did:t3n:".len()..]).ok()
}

pub fn profile_key(user_did_hex: &str) -> Vec<u8> {
    format!("p:{user_did_hex}").into_bytes()
}

pub fn match_id_for(a_hex: &str, b_hex: &str) -> String {
    let (lo, hi) = if a_hex <= b_hex { (a_hex, b_hex) } else { (b_hex, a_hex) };
    format!("{lo}:{hi}")
}

pub fn parse_match_id(id: &str) -> Option<(String, String)> {
    let (a, b) = id.split_once(':')?;
    if a.len() != 40 || b.len() != 40 || a >= b { return None; }
    if !a.bytes().chain(b.bytes()).all(|c| c.is_ascii_hexdigit()) { return None; }
    Some((a.to_string(), b.to_string()))
}

pub fn match_key(match_id: &str) -> Vec<u8> { format!("m:{match_id}").into_bytes() }

pub fn share_key(recipient_hex: &str, match_id: &str) -> Vec<u8> {
    format!("s:{recipient_hex}:{match_id}").into_bytes()
}

pub fn validate_profile(p: &ProfileInput) -> Result<(), String> {
    if p.schema != SCHEMA { return Err("invalid profile: schema must be tester.v1".into()); }
    if !p.demo_url.starts_with("https://") || p.demo_url.len() > 500
        || p.demo_url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("invalid profile: demo_url must be https:// and <= 500 chars".into());
    }
    if !CATEGORIES.contains(&p.category.as_str()) { return Err("invalid profile: unknown category".into()); }
    for (name, list, allowed) in [
        ("feedback_tags", &p.feedback_tags, TAGS),
        ("skill_tags", &p.skill_tags, TAGS),
        ("languages", &p.languages, LANGUAGES),
        ("availability", &p.availability, AVAILABILITY),
    ] {
        if list.is_empty() || list.len() > 16 { return Err(format!("invalid profile: {name} count")); }
        if !list.iter().all(|v| allowed.contains(&v.as_str())) {
            return Err(format!("invalid profile: {name} has unknown value"));
        }
    }
    if !TIMEZONES.contains(&p.timezone_bucket.as_str()) {
        return Err("invalid profile: unknown timezone_bucket".into());
    }
    if p.contact_ciphertext.len() < 24 || p.contact_ciphertext.len() > 8192
        || !p.contact_ciphertext.starts_with("v1.")
        || !p.contact_ciphertext.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_') {
        return Err("invalid profile: contact_ciphertext must be opaque v1 envelope".into());
    }
    if p.contact_public_key.len() > 2048 || !p.contact_public_key.contains("\"kty\":\"EC\"")
        || !p.contact_public_key.contains("\"crv\":\"P-256\"") {
        return Err("invalid profile: contact_public_key must be P-256 JWK JSON".into());
    }
    Ok(())
}

fn shares_any(a: &[String], b: &[String]) -> bool {
    a.iter().any(|x| b.iter().any(|y| x == y))
}

fn tz_hours(bucket: &str) -> Option<i32> {
    bucket.strip_prefix("UTC")?.parse::<i32>().ok()
}

/// Deterministic reciprocal compatibility from non-sensitive tags only.
/// Both sides must offer a skill the other seeks, share a language and an
/// availability window, and be within two hours of each other's timezone.
pub fn reciprocal_match(a: &ProfileInput, b: &ProfileInput) -> bool {
    let a_offers_for_b = shares_any(&a.skill_tags, &b.feedback_tags);
    let b_offers_for_a = shares_any(&b.skill_tags, &a.feedback_tags);
    let shared_language = shares_any(&a.languages, &b.languages);
    let shared_time = shares_any(&a.availability, &b.availability);
    let close_tz = match (tz_hours(&a.timezone_bucket), tz_hours(&b.timezone_bucket)) {
        (Some(x), Some(y)) => (x - y).abs() <= 2,
        _ => false,
    };
    a_offers_for_b && b_offers_for_a && shared_language && shared_time && close_tz
}

impl MatchRecord {
    pub fn side_a(&self, caller_hex: &str) -> bool { caller_hex == self.a }
    pub fn is_party(&self, caller_hex: &str) -> bool { caller_hex == self.a || caller_hex == self.b }
    pub fn other(&self, caller_hex: &str) -> Option<&str> {
        if caller_hex == self.a { Some(&self.b) } else if caller_hex == self.b { Some(&self.a) } else { None }
    }
    pub fn both_consented(&self) -> bool { self.consent_a && self.consent_b }
    pub fn completed(&self) -> bool { self.attest_a && self.attest_b }
    pub fn consent_side(&mut self, caller_hex: &str) {
        if caller_hex == self.a { self.consent_a = true; } else if caller_hex == self.b { self.consent_b = true; }
    }
    pub fn mark_share(&mut self, caller_hex: &str) {
        if caller_hex == self.a { self.share_a = true; } else if caller_hex == self.b { self.share_b = true; }
    }
    pub fn share_ready_for(&self, caller_hex: &str) -> bool {
        if !self.both_consented() { return false; }
        if caller_hex == self.a { self.share_b } else if caller_hex == self.b { self.share_a } else { false }
    }
    /// Returns true when both parties have now attested. Repeating one's
    /// attestation never adds a second completion or changes completed_at.
    pub fn attest_side(&mut self, caller_hex: &str, now: u64) -> bool {
        if caller_hex == self.a { self.attest_a = true; }
        else if caller_hex == self.b { self.attest_b = true; }
        if self.attest_a && self.attest_b {
            if self.completed_at == 0 { self.completed_at = now; }
            true
        } else { false }
    }
}
