use reciprocal_tester::logic::*;

fn profile(skill: &[&str], seek: &[&str], lang: &str, tz: &str) -> ProfileInput {
    ProfileInput {
        schema: SCHEMA.into(),
        demo_url: "https://example.invalid/demo".into(),
        category: "support-agent".into(),
        feedback_tags: seek.iter().map(|s| s.to_string()).collect(),
        skill_tags: skill.iter().map(|s| s.to_string()).collect(),
        languages: vec![lang.into()],
        timezone_bucket: tz.into(),
        availability: vec!["weekdays".into()],
        contact_ciphertext: "v1.aaaa.bbbb.cccc.dddd.eeee".into(),
        contact_public_key: "{\"kty\":\"EC\",\"crv\":\"P-256\"}".into(),
    }
}

#[test]
fn reciprocal_match_requires_both_directions() {
    let a = profile(&["security-review"], &["latency"], "en", "UTC+7");
    let b = profile(&["latency"], &["security-review"], "en", "UTC+8");
    assert!(reciprocal_match(&a, &b));
    let one_way = profile(&["unrelated"], &["latency"], "en", "UTC+8");
    assert!(!reciprocal_match(&a, &one_way));
    let far = profile(&["latency"], &["security-review"], "en", "UTC-5");
    assert!(!reciprocal_match(&a, &far));
    let no_lang = profile(&["latency"], &["security-review"], "id", "UTC+8");
    assert!(!reciprocal_match(&a, &no_lang));
}

#[test]
fn profile_validation_and_did_parsing() {
    let p = profile(&["security-review"], &["latency"], "en", "UTC+7");
    assert!(validate_profile(&p).is_ok());
    let mut bad = p.clone();
    bad.demo_url = "http://example.invalid".into();
    assert!(validate_profile(&bad).is_err());
    let mut bad2 = p.clone();
    bad2.feedback_tags = vec!["income".into()];
    assert!(validate_profile(&bad2).is_err());
    assert!(is_valid_did("did:t3n:aa707872b96791270e4fbf24aa7f7445a9dcebd1"));
    assert!(!is_valid_did("did:t3n:xyz"));
}

#[test]
fn match_record_two_party_consent_share_and_attest_idempotent() {
    let a = "aa".repeat(20);
    let b = "bb".repeat(20);
    let id = match_id_for(&a, &b);
    assert_eq!(id, format!("{a}:{b}"));
    let (lo, hi) = parse_match_id(&id).unwrap();
    let mut m = MatchRecord {
        a: lo, b: hi, created_at: 1, consent_a: false, consent_b: false,
        attest_a: false, attest_b: false, completed_at: 0, share_a: false, share_b: false,
    };
    m.consent_side(&a);
    assert!(!m.both_consented());
    assert!(!m.attest_side(&a, 10));
    assert!(!m.completed());
    assert_eq!(m.completed_at, 0);
    m.consent_side(&b);
    assert!(m.both_consented());
    assert!(!m.share_ready_for(&a));
    m.mark_share(&b);
    assert!(m.share_ready_for(&a));
    assert!(!m.share_ready_for(&b));
    // Party A alone has attested; party B's attestation completes it once.
    assert!(m.attest_side(&b, 11));
    assert_eq!(m.completed_at, 11);
    // Repeating either attestation never changes completion time or count.
    assert!(m.attest_side(&a, 99));
    assert!(m.attest_side(&b, 100));
    assert_eq!(m.completed_at, 11);
    assert_eq!((m.attest_a as u8) + (m.attest_b as u8), 2);
    assert!(m.other(&a) == Some(b.as_str()));
    assert!(!m.is_party("cc"));
}

#[test]
fn cooldown_is_300s_and_contact_fields_stay_opaque_and_public_key_validated() {
    assert_eq!(COOLDOWN_SECS, 300);
    let p = profile(&["security-review"], &["latency"], "en", "UTC+7");
    assert!(validate_profile(&p).is_ok());
    let mut bad_ct = p.clone();
    bad_ct.contact_ciphertext = "Synthetic Tester <a@example.invalid>".into();
    assert!(validate_profile(&bad_ct).is_err());
    let mut bad_key = p.clone();
    bad_key.contact_public_key = "not-a-jwk".into();
    assert!(validate_profile(&bad_key).is_err());
    let mut bad_schema = p.clone();
    bad_schema.schema = "tester.v2".into();
    assert!(validate_profile(&bad_schema).is_err());
}
