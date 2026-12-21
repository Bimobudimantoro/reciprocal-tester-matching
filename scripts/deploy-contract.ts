// Register the product contract `tester` (version 0.1.0) and private map `tester_v1`.
// Records tenant balance before/after each metered control operation. No org/agent is created.
import { readFile, writeFile, mkdir } from "fs/promises";
import { getContractVersion, getNodeUrl } from "@terminal3/t3n-sdk";
import { makeClient, stamp, balanceOf, err, ORG_DID, AGENT_DID } from "../spike/lib.ts";

const TAIL = "tester";
const VERSION = "0.1.0";
const MAP_TAIL = "tester_v1";
const TENANT_TID = (process.env.TENANT_DID ?? "did:t3n:761ddd841b74b45e4d44cb31bf470e813b604f77").slice("did:t3n:".length);
const CONTRACT_NAME = `z:${TENANT_TID}:${TAIL}`;

const { client, did } = await makeClient();
const tenant = new (await import("@terminal3/t3n-sdk")).TenantClient({ t3n: client, baseUrl: getNodeUrl(), tenantDid: did });
const out: any = {
  stamp_start: stamp(), tenant_did: did, org_did: ORG_DID, agent_did: AGENT_DID,
  contract_name: CONTRACT_NAME, version: VERSION, map_tail: MAP_TAIL, steps: [],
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
  const res = await tenant.contracts.register({ tail: TAIL, version: VERSION, wasm: await readFile("contract/target/wasm32-wasip2/release/reciprocal_tester.wasm") });
  out.contract_id = res.contract_id;
  return res;
});

if (out.contract_id !== undefined) {
  await step("map.create", async () => {
    const acl = { writers: { only: [out.contract_id] }, readers: { only: [out.contract_id] } };
    try {
      return await tenant.maps.create({ tail: MAP_TAIL, visibility: "private", ...acl });
    } catch (e) {
      if (!/already.?exists/i.test(String((e as Error).message))) throw e;
      return await tenant.maps.update(MAP_TAIL, acl);
    }
  });
}

out.contract_version = await getContractVersion(getNodeUrl(), CONTRACT_NAME);
out.stamp_end = stamp();
await mkdir("evidence", { recursive: true });
await writeFile("evidence/deploy-contract.json", JSON.stringify(out, null, 2));
console.log("RESULT:", JSON.stringify({ contract_id: out.contract_id, contract_version: out.contract_version, steps: out.steps }));
process.exit(0);
