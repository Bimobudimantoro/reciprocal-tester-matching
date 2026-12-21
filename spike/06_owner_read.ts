// Step 8 — can the map OWNER (tenant Bimo) read the spike record straight from the vault map?
// Docs: https://docs.terminal3.io/t3n/how-t3n-works/z-namespace.md (access model)
//       https://docs.terminal3.io/developers/adk/tips/create-kv-maps.md
import { TenantClient, getNodeUrl } from "@terminal3/t3n-sdk";
import { makeClient, stamp, err, ORG_DID } from "./lib.ts";

const SECOND_DID = process.env.SPIKE_SECOND_DID;
if (!SECOND_DID) {
  console.error("set SPIKE_SECOND_DID to the second identity's DID");
  process.exit(2);
}
const recordKey = Buffer.from(SECOND_DID.replace("did:t3n:", ""), "hex").toString("hex");

const { client, did } = await makeClient();
const tenant = new TenantClient({ t3n: client, baseUrl: getNodeUrl(), tenantDid: did });

console.log("stamp:", stamp());
console.log("owner_did:", did);
console.log("org_did:", ORG_DID);
console.log("record_key:", recordKey, `(len=${recordKey.length})`);

try {
  const value = await tenant.maps.entryGet("vault", recordKey);
  if (value === null) {
    console.log("owner_read: null (key absent)");
  } else {
    const obj = JSON.parse(value);
    console.log("owner_read: READABLE");
    console.log("owner_read_full_name:", obj.full_name);
    console.log("owner_read_keys:", Object.keys(obj).sort().join(","));
    console.log("owner_read_bytes:", value.length);
  }
} catch (e) {
  console.log("owner_read: FAILED");
  console.log("owner_read_error:", JSON.stringify(err(e)));
}
process.exit(0);
