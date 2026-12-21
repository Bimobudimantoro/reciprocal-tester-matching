// Traction ledger computation. External counts come only from recorded events
// whose actor and counterparty DIDs are not in the excluded internal DID set.
export const TRACTION_EVENT_TYPES = new Set([
  "registered_tester",
  "verified_match",
  "completed_attestation",
  "agent_grant_active",
  "agent_grant_revoked",
]);

export function validateLedger(ledger) {
  if (!ledger || ledger.schema !== "traction-events.v1") throw new Error("traction ledger schema must be traction-events.v1");
  if (!Array.isArray(ledger.events)) throw new Error("traction ledger events must be an array");
  if (!ledger.excluded_dids || typeof ledger.excluded_dids !== "object") throw new Error("traction ledger excluded_dids required");
  const seenActionIds = new Set();
  for (const [i, e] of ledger.events.entries()) {
    if (!e || typeof e !== "object") throw new Error(`event ${i} is not an object`);
    if (!TRACTION_EVENT_TYPES.has(e.type)) throw new Error(`event ${i} has unknown type`);
    if (typeof e.actor_did !== "string" || !e.actor_did.startsWith("did:t3n:")) throw new Error(`event ${i} invalid actor_did`);
    if (e.counterparty_did !== undefined && (typeof e.counterparty_did !== "string" || !e.counterparty_did.startsWith("did:t3n:"))) throw new Error(`event ${i} invalid counterparty_did`);
    if (typeof e.evidence_ref !== "string" || !e.evidence_ref.length) throw new Error(`event ${i} needs evidence_ref`);
    if (typeof e.action_id !== "string" || !e.action_id.length) throw new Error(`event ${i} needs action_id`);
    if (seenActionIds.has(e.action_id)) throw new Error(`event ${i} duplicate action_id: ${e.action_id}`);
    seenActionIds.add(e.action_id);
  }
}

export function computeTraction(ledger) {
  validateLedger(ledger);
  const excludedSet = new Set(Object.values(ledger.excluded_dids));
  const events = ledger.events.filter((e) => e.outcome !== "rejected" && e.status !== "rejected");
  const isInternal = (e) => excludedSet.has(e.actor_did) || (e.counterparty_did && excludedSet.has(e.counterparty_did));
  const count = (pred) => events.filter(pred);
  const pairKey = (e) => [e.actor_did, e.counterparty_did].sort().join("|");

  const externalEvents = count((e) => !isInternal(e));
  const externalTesters = new Set(externalEvents.filter((e) => e.type === "registered_tester").map((e) => e.actor_did));
  const externalMatches = new Set(externalEvents.filter((e) => e.type === "verified_match" && e.counterparty_did).map(pairKey));
  const externalAttests = new Set(externalEvents.filter((e) => e.type === "completed_attestation" && e.counterparty_did).map(pairKey));
  const externalGrants = new Set(externalEvents.filter((e) => e.type === "agent_grant_active").map((e) => `${e.actor_did}|${e.grant_id || e.action_id}`));
  for (const e of externalEvents.filter((x) => x.type === "agent_grant_revoked")) externalGrants.delete(`${e.actor_did}|${e.grant_id || e.action_id}`);

  const controlledDid = ledger.excluded_dids.controlled;
  const controlledEvents = events.filter((e) => e.actor_did === controlledDid || e.counterparty_did === controlledDid);
  const controlledPairs = new Set(controlledEvents.filter((e) => e.counterparty_did).map(pairKey));
  const controlledAttestPairs = new Set(controlledEvents.filter((e) => e.type === "completed_attestation" && e.counterparty_did).map(pairKey));
  const controlledGrantActive = new Set(controlledEvents.filter((e) => e.type === "agent_grant_active").map((e) => `${e.actor_did}|${e.grant_id || e.action_id}`));
  for (const e of controlledEvents.filter((x) => x.type === "agent_grant_revoked")) controlledGrantActive.delete(`${e.actor_did}|${e.grant_id || e.action_id}`);

  return {
    traction: {
      external_verified_matches: externalMatches.size,
      external_completed_attestations: externalAttests.size,
      external_active_agent_grants: externalGrants.size,
      external_registered_testers: externalTesters.size,
      note: "External counts are derived only from traction events whose actor and counterparty DIDs are not in excluded_dids. No external user is counted without a recorded event.",
    },
    internal_controlled: {
      excluded_from_traction: true,
      verified_matches: controlledPairs.size,
      completed_attestations: controlledAttestPairs.size,
      active_agent_grants: controlledGrantActive.size,
    },
    counts_meta: {
      ledger_schema: ledger.schema,
      events_total: ledger.events.length,
      events_counted: events.length,
      events_excluded: ledger.events.length - events.length,
      excluded_dids: ledger.excluded_dids,
      external_events: externalEvents.length,
      controlled_events: controlledEvents.length,
    },
  };
}
