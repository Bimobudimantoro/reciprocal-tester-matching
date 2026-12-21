// Step 4 — second identity grants the existing agent exactly ONE function (`check`)
// with a 7-day validity window. No org membership is added.
// Docs: https://docs.terminal3.io/developers/adk/get-started/member-delegation.md
import { getContractVersion, getNodeUrl } from "@terminal3/t3n-sdk";
import { makeClientForKey, secondKey, stamp, balanceOf, err, CONTRACT_NAME, AGENT_DID } from "./lib.ts";

const contractName = CONTRACT_NAME;
const contractVersion = await getContractVersion(getNodeUrl(), contractName);
const nowSecs = Math.floor(Date.now() / 1000);
const window = { valid_from_secs: nowSecs, valid_until_secs: nowSecs + 7 * 24 * 3600 };

const { client, did } = await makeClientForKey(secondKey());
console.log("stamp_before:", stamp());
console.log("second_did:", did);
console.log("agent_did:", AGENT_DID);
console.log("contract:", contractName, contractVersion);
console.log("window:", JSON.stringify(window));

const before = await balanceOf(client);
console.log("balance_before:", before.base);

try {
  const res = await client.updateMemberDelegation({
    grantee: AGENT_DID,
    contract_id: contractName,
    version_req: contractVersion,
    function: "check",
    scopes: [],
    allowed_hosts: [],
    window,
  });
  console.log("grant_ok: true");
  console.log("grant_preserved_rows:", JSON.stringify(res.preservedRows));
} catch (e) {
  console.log("grant_ok: false");
  console.log("grant_error:", JSON.stringify(err(e)));
}

const doc = await client.getMemberDelegation();
console.log("delegation_doc:", JSON.stringify(doc));
const after = await balanceOf(client);
console.log("stamp_after:", stamp());
console.log("balance_after:", after.base, "delta_base:", after.base - before.base);
process.exit(0);
