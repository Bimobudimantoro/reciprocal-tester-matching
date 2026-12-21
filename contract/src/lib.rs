//! `z:<tenant>:tester` — Confidential Reciprocal Tester Matching.
//! Adapted from Terminal 3 agent-vault-starter (Apache-2.0; see NOTICE).

extern crate alloc;

pub mod logic;

#[cfg(target_arch = "wasm32")]
mod guest {
    use alloc::format;
    use alloc::string::{String, ToString};
    use alloc::vec::Vec;
    use serde::de::DeserializeOwned;
    use serde_json::{json, Value};

    use super::logic::{
        self, MatchCheckInput, MatchIdInput, MatchRecord, ProfileInput, ShareInput, StoredProfile,
    };

    wit_bindgen::generate!({ world: "reciprocal-tester", path: "wit", generate_all });

    use exports::z::reciprocal_tester::contracts::{GenericInput, Guest};
    use host::interfaces::{kv_store, logging};
    use host::tenant::tenant_context;

    fn map_name() -> String {
        format!("z:{}:{}", hex::encode(tenant_context::tenant_did()), logic::MAP_TAIL)
    }

    fn input<T: DeserializeOwned>(req: &GenericInput) -> Result<T, String> {
        let bytes = req.input.as_deref().ok_or_else(|| "missing input".to_string())?;
        serde_json::from_slice(bytes).map_err(|e| format!("invalid input: {e}"))
    }

    fn reply(v: Value) -> Result<Vec<u8>, String> {
        serde_json::to_vec(&v).map_err(|e| e.to_string())
    }

    fn caller_hex() -> Result<String, String> {
        let did = tenant_context::calling_user_did()
            .ok_or_else(|| "no calling user: use an authenticated T3N session".to_string())?;
        Ok(hex::encode(did))
    }

    fn self_hex() -> Result<String, String> {
        if tenant_context::is_delegated() {
            return Err("self-only: an agent cannot do this for the member".to_string());
        }
        caller_hex()
    }

    fn did_from_hex(h: &str) -> String { format!("did:t3n:{h}") }

    fn load_profile(user_hex: &str) -> Result<Option<StoredProfile>, String> {
        let bytes = kv_store::get(&map_name(), &logic::profile_key(user_hex))?;
        match bytes {
            None => Ok(None),
            Some(b) => serde_json::from_slice(&b).map(Some).map_err(|_| "stored profile is corrupt".to_string()),
        }
    }

    fn save_profile(user_hex: &str, p: &StoredProfile) -> Result<(), String> {
        let bytes = serde_json::to_vec(p).map_err(|e| e.to_string())?;
        kv_store::put(&map_name(), &logic::profile_key(user_hex), &bytes)
    }

    struct Component;

    impl Guest for Component {
        fn store(req: GenericInput) -> Result<Vec<u8>, String> {
            let me = self_hex()?;
            let p: ProfileInput = input(&req)?;
            logic::validate_profile(&p)?;
            let now = tenant_context::cluster_timestamp_secs();
            let mut stored = load_profile(&me)?.unwrap_or(StoredProfile {
                profile: p.clone(), updated_at: now, last_checks: Default::default(),
            });
            stored.profile = p;
            stored.updated_at = now;
            save_profile(&me, &stored)?;
            logging::info("store: tester profile saved")?;
            reply(json!({
                "stored": true,
                "updated_at": now,
                "custom": { "tester_op": "store" }
            }))
        }

        fn match_check(req: GenericInput) -> Result<Vec<u8>, String> {
            let me = caller_hex()?;
            let i: MatchCheckInput = input(&req)?;
            let candidate_hex = logic::parse_did_bytes(&i.candidate_did)
                .map(hex::encode)
                .ok_or_else(|| "invalid candidate_did".to_string())?;
            if candidate_hex == me { return Err("cannot match-check yourself".to_string()); }
            let now = tenant_context::cluster_timestamp_secs();
            let mut mine = load_profile(&me)?.ok_or_else(|| "store your profile first".to_string())?;
            if let Some(last) = mine.last_checks.get(&candidate_hex).copied() {
                if now.saturating_sub(last) < logic::COOLDOWN_SECS {
                    return Err(format!(
                        "cooldown: wait {} seconds before checking this candidate again",
                        logic::COOLDOWN_SECS - now.saturating_sub(last)
                    ));
                }
            }
            mine.last_checks.insert(candidate_hex.clone(), now);
            save_profile(&me, &mine)?;

            let Some(theirs) = load_profile(&candidate_hex)? else {
                return reply(json!({ "matched": false, "custom": { "tester_op": "match_check", "result": "no_match" } }));
            };
            if !logic::reciprocal_match(&mine.profile, &theirs.profile) {
                return reply(json!({
                    "matched": false,
                    "custom": { "tester_op": "match_check", "result": "no_match" }
                }));
            }
            let (lo, hi) = if me <= candidate_hex { (me.clone(), candidate_hex.clone()) } else { (candidate_hex.clone(), me.clone()) };
            let match_id = logic::match_id_for(&me, &candidate_hex);
            let key = logic::match_key(&match_id);
            let mut rec: MatchRecord = match kv_store::get(&map_name(), &key)? {
                Some(b) => serde_json::from_slice(&b).map_err(|_| "stored match is corrupt".to_string())?,
                None => MatchRecord {
                    a: lo, b: hi, created_at: now, consent_a: false, consent_b: false,
                    attest_a: false, attest_b: false, completed_at: 0, share_a: false, share_b: false,
                },
            };
            let rec_bytes = serde_json::to_vec(&rec).map_err(|e| e.to_string())?;
            kv_store::put(&map_name(), &key, &rec_bytes)?;
            logging::info("match_check: reciprocal match recorded")?;
            reply(json!({
                "matched": true,
                "match_id": match_id,
                "peer_did": did_from_hex(&candidate_hex),
                "peer_demo_url": theirs.profile.demo_url,
                "peer_category": theirs.profile.category,
                "peer_feedback_tags": theirs.profile.feedback_tags,
                "peer_skill_tags": theirs.profile.skill_tags,
                "peer_languages": theirs.profile.languages,
                "peer_timezone_bucket": theirs.profile.timezone_bucket,
                "peer_availability": theirs.profile.availability,
                "peer_contact_public_key": theirs.profile.contact_public_key,
                "both_consented": rec.both_consented(),
                "you_consented": rec.consent_a || rec.consent_b,
                "completed": rec.completed(),
                "custom": { "tester_op": "match_check", "result": "match", "match_id": match_id }
            }))
        }

        fn list_testers(_req: GenericInput) -> Result<Vec<u8>, String> {
            let _me = caller_hex()?;
            let rows = kv_store::scan(&map_name(), b"p:", b"q:", 500)?;
            let mut dids: Vec<String> = Vec::new();
            for (k, _) in rows {
                let ks = String::from_utf8(k).map_err(|_| "corrupt key".to_string())?;
                if let Some(h) = ks.strip_prefix("p:") {
                    if h.len() == 40 && h.bytes().all(|c| c.is_ascii_hexdigit()) {
                        dids.push(did_from_hex(h));
                    }
                }
            }
            dids.sort();
            reply(json!({ "testers": dids, "count": dids.len(), "custom": { "tester_op": "list_testers" } }))
        }

        fn my_matches(_req: GenericInput) -> Result<Vec<u8>, String> {
            let me = self_hex()?;
            let rows = kv_store::scan(&map_name(), b"m:", b"n:", 500)?;
            let mut out: Vec<Value> = Vec::new();
            for (k, v) in rows.into_iter().rev() {
                let ks = String::from_utf8(k).map_err(|_| "corrupt key".to_string())?;
                let Some(match_id) = ks.strip_prefix("m:") else { continue };
                let rec: MatchRecord = match serde_json::from_slice(&v) {
                    Ok(r) => r, Err(_) => continue,
                };
                if !rec.is_party(&me) { continue; }
                let side_a = rec.side_a(&me);
                let Some(peer) = rec.other(&me) else { continue };
                let peer_public_key = load_profile(peer)?.map(|p| p.profile.contact_public_key).unwrap_or_default();
                out.push(json!({
                    "match_id": match_id,
                    "peer_did": did_from_hex(peer),
                    "peer_contact_public_key": peer_public_key,
                    "created_at": rec.created_at,
                    "you_consented": if side_a { rec.consent_a } else { rec.consent_b },
                    "peer_consented": if side_a { rec.consent_b } else { rec.consent_a },
                    "both_consented": rec.both_consented(),
                    "you_attested": if side_a { rec.attest_a } else { rec.attest_b },
                    "peer_attested": if side_a { rec.attest_b } else { rec.attest_a },
                    "completed": rec.completed(),
                    "completed_at": rec.completed_at,
                    "share_ready": rec.share_ready_for(&me),
                }));
            }
            reply(json!({ "matches": out, "count": out.len(), "custom": { "tester_op": "my_matches" } }))
        }

        fn consent(req: GenericInput) -> Result<Vec<u8>, String> {
            let me = self_hex()?;
            let i: MatchIdInput = input(&req)?;
            let key = logic::match_key(&i.match_id);
            let mut rec: MatchRecord = match kv_store::get(&map_name(), &key)? {
                Some(b) => serde_json::from_slice(&b).map_err(|_| "stored match is corrupt".to_string())?,
                None => return Err("match not found".to_string()),
            };
            if !rec.is_party(&me) { return Err("not a party to this match".to_string()); }
            rec.consent_side(&me);
            let bytes = serde_json::to_vec(&rec).map_err(|e| e.to_string())?;
            kv_store::put(&map_name(), &key, &bytes)?;
            logging::info("consent: recorded explicit reveal consent")?;
            reply(json!({
                "match_id": i.match_id,
                "you_consented": true,
                "both_consented": rec.both_consented(),
                "custom": { "tester_op": "consent", "match_id": i.match_id, "both": if rec.both_consented() { "true" } else { "false" } }
            }))
        }

        fn share_contact(req: GenericInput) -> Result<Vec<u8>, String> {
            let me = self_hex()?;
            let i: ShareInput = input(&req)?;
            let recipient_hex = logic::parse_did_bytes(&i.recipient_did)
                .map(hex::encode).ok_or_else(|| "invalid recipient_did".to_string())?;
            let key = logic::match_key(&i.match_id);
            let mut rec: MatchRecord = match kv_store::get(&map_name(), &key)? {
                Some(b) => serde_json::from_slice(&b).map_err(|_| "stored match is corrupt".to_string())?,
                None => return Err("match not found".to_string()),
            };
            if !rec.is_party(&me) { return Err("not a party to this match".to_string()); }
            if rec.other(&me) != Some(recipient_hex.as_str()) {
                return Err("recipient is not your matched partner".to_string());
            }
            if !rec.both_consented() {
                return Err("both parties must explicitly consent before contact share".to_string());
            }
            if i.ciphertext.len() < 24 || i.ciphertext.len() > 8192 || !i.ciphertext.starts_with("v1.")
                || !i.ciphertext.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_') {
                return Err("ciphertext must be an opaque v1 envelope".to_string());
            }
            kv_store::put(&map_name(), &logic::share_key(&recipient_hex, &i.match_id), i.ciphertext.as_bytes())?;
            rec.mark_share(&me);
            let bytes = serde_json::to_vec(&rec).map_err(|e| e.to_string())?;
            kv_store::put(&map_name(), &key, &bytes)?;
            logging::info("share_contact: encrypted contact envelope stored")?;
            reply(json!({
                "shared": true,
                "match_id": i.match_id,
                "recipient_did": i.recipient_did,
                "custom": { "tester_op": "share_contact", "match_id": i.match_id }
            }))
        }

        fn get_share(req: GenericInput) -> Result<Vec<u8>, String> {
            let me = self_hex()?;
            let i: MatchIdInput = input(&req)?;
            let rec: MatchRecord = match kv_store::get(&map_name(), &logic::match_key(&i.match_id))? {
                Some(b) => serde_json::from_slice(&b).map_err(|_| "stored match is corrupt".to_string())?,
                None => return Err("match not found".to_string()),
            };
            if !rec.is_party(&me) { return Err("not a party to this match".to_string()); }
            if !rec.share_ready_for(&me) {
                return reply(json!({ "available": false, "custom": { "tester_op": "get_share", "match_id": i.match_id } }));
            }
            let bytes = kv_store::get(&map_name(), &logic::share_key(&me, &i.match_id))?;
            match bytes {
                Some(b) => reply(json!({
                    "available": true,
                    "match_id": i.match_id,
                    "ciphertext": String::from_utf8(b).map_err(|_| "corrupt envelope".to_string())?,
                    "custom": { "tester_op": "get_share", "match_id": i.match_id }
                })),
                None => reply(json!({ "available": false, "custom": { "tester_op": "get_share", "match_id": i.match_id } })),
            }
        }

        fn attest(req: GenericInput) -> Result<Vec<u8>, String> {
            let me = self_hex()?;
            let i: MatchIdInput = input(&req)?;
            let key = logic::match_key(&i.match_id);
            let mut rec: MatchRecord = match kv_store::get(&map_name(), &key)? {
                Some(b) => serde_json::from_slice(&b).map_err(|_| "stored match is corrupt".to_string())?,
                None => return Err("match not found".to_string()),
            };
            if !rec.is_party(&me) { return Err("not a party to this match".to_string()); }
            let now = tenant_context::cluster_timestamp_secs();
            let completed = rec.attest_side(&me, now);
            let bytes = serde_json::to_vec(&rec).map_err(|e| e.to_string())?;
            kv_store::put(&map_name(), &key, &bytes)?;
            logging::info("attest: idempotent completion attestation recorded")?;
            reply(json!({
                "match_id": i.match_id,
                "you_attested": true,
                "completed": completed,
                "completed_at": rec.completed_at,
                "attestations": (rec.attest_a as u8) + (rec.attest_b as u8),
                "custom": {
                    "tester_op": "attest",
                    "match_id": i.match_id,
                    "completed": if completed { "true" } else { "false" }
                }
            }))
        }

        fn forget(_req: GenericInput) -> Result<Vec<u8>, String> {
            let me = self_hex()?;
            let deleted = kv_store::delete(&map_name(), &logic::profile_key(&me))?;
            logging::info("forget: tester profile deleted")?;
            reply(json!({ "deleted": deleted, "custom": { "tester_op": "forget" } }))
        }
    }

    export!(Component);
}
