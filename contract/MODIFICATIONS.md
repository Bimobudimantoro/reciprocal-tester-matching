# Modifications

Adapted from Terminal 3 `agent-vault-starter`, Copyright 2026 Terminal 3
(Apache-2.0; see `LICENSE` and `NOTICE`).

Changes for Confidential Reciprocal Tester Matching:

- New package/world `z:reciprocal-tester@0.2.0`, registered under tenant tail `tester`.
- Replaced the bank-style customer vault schema with the `tester.v1` tester profile
  (demo URL, tag categories, languages, timezone bucket, availability, opaque
  client-encrypted contact ciphertext and public contact key).
- Replaced yes/no financial rules with deterministic reciprocal matching,
  match records, explicit two-party consent, client-side encrypted contact
  sharing, and idempotent two-party completion attestations.
- Retained the starter's map-only storage pattern, self-only writes, and the
  Apache-2.0 license and NOTICE.

Version 0.2.0 (2026-12-21):

- `match_check` and `my_matches` return the matched peer's `contact_public_key`
  (P-256 JWK) so the client can encrypt contact only after mutual consent.
  The encrypted contact envelope is never returned by either function.
- Match-check cooldown raised from 60 to 300 seconds per caller/candidate pair.
- No schema change: stored tester profiles remain `tester.v1` in `tester_v1`.
