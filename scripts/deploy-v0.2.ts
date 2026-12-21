// Register product contract version 0.2.0 (peer public key + 300s cooldown)
// under the existing tenant tail `tester`, reuse private map `tester_v1`.
// Records tenant balance before/after each metered control operation.
// No new org/agent, no fundAgent, no top-up.
import { readFile, writeFile, mkdir } from "fs/promises";
import { getContractVersion, getNodeUrl, TenantClient } from "@terminal3/t3n-sdk";
import { makeClient, stamp, balanceOf, err, ORG_DID, AGENT_DID } from "../spike/lib.ts";

const TAIL = "tester";
const VERSION = "0.2.0";
const MAP_TAIL = "tester_v1";
const TENANT_TID = (process.env.TENANT_DID ?? "did:t3n:761ddd841b74b45e4d44cb31bf470e813b604f77").slice("did:t3n:".length);
const CONTRACT_NAME = `z:${TENANT_TID}:${TAIL}`;
const PREVIOUS_CONTRACT_ID = Number(process.env.CONTRACT_ID ?? "1343");

const { client, did } = await makeClient();
const tenant = new TenantClient({ t3n: client, baseUrl: getNodeUrl(), tenantDid: did });
const out: any = {
  stamp_start: stamp(), tenant_did: did, org_did: ORG_DID, agent_did: AGENT_DID,
  contract_name: CONTRACT_NAME, version: VERSION, map_tail: MAP_TAIL,
  previous_contract_id: PREVIOUS_CONTRACT_ID, steps: [],
};

async function step(name: string, fn: () => Promise<any>) {
  const before = await balanceOf(client);
  let result: any, error: any;
  try { result = await fn(); } catch (e) { error = err(e); }
  const after = await balanceOf(client);
  const rec = { name, before_base: before.base, after_base: after.base, delta_base: after.base - before.base, result, error };
  out.steps.push(rec);
  console.log(JSON.stringify(rec));
  return rec;
}

await step("contract.register", async () => {
  const res = await tenant.contracts.register({
    tail: TAIL,
    version: VERSION,
    wasm: await readFile("contract/target/wasm32-wasip2/release/reciprocal_tester.wasm"),
  });
  out.contract_id = res.contract_id;
  return res;
});

if (out.contract_id !== undefined && out.contract_id !== PREVIOUS_CONTRACT_ID) {
  await step("map.update_acl", async () => {
    const acl = { writers: { only: [out.contract_id] }, readers: { only: [out.contract_id] } };
    return await tenant.maps.update(MAP_TAIL, acl);
  });
} else {
  out.map_acl_update = "skipped: contract_id unchanged";
  console.log("SKIP map.update_acl: contract_id unchanged");
}

out.contract_version = await getContractVersion(getNodeUrl(), CONTRACT_NAME);
out.tenant_balance_end = (await balanceOf(client)).base;
out.stamp_end = stamp();
await mkdir("evidence", { recursive: true });
await writeFile("evidence/deploy-v0.2.json", JSON.stringify(out, null, 2));
console.log("RESULT:", JSON.stringify({ contract_id: out.contract_id, contract_version: out.contract_version, steps: out.steps }));
process.exit(0);
