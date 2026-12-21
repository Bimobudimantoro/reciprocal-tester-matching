// Step 3b — second identity stores a synthetic tester record (self call, no pii_did).
// Docs: https://docs.terminal3.io/developers/adk/get-started/walkthrough/invoke-contract.md
import { readFile } from "fs/promises";
import { getContractVersion, getNodeUrl } from "@terminal3/t3n-sdk";
import { makeClientForKey, secondKey, stamp, balanceOf, activityCount, err, CONTRACT_NAME } from "./lib.ts";

const contractName = CONTRACT_NAME;
const contractVersion = await getContractVersion(getNodeUrl(), contractName);
const record = JSON.parse(await readFile(new URL("./tester-spike.json", import.meta.url), "utf8"));

const { client, did } = await makeClientForKey(secondKey());
console.log("stamp_before:", stamp());
console.log("second_did:", did);
console.log("contract:", contractName, contractVersion);
const before = await balanceOf(client);
const actBefore = await activityCount(client);
console.log("balance_before:", before.base, "activity_before:", actBefore);

try {
  const stored = await client.executeAndDecode({
    contract_id: contractName,
    contract_version: contractVersion,
    function_name: "store",
    input: record,
  });
  console.log("store_result:", JSON.stringify(stored));
  console.log("store_ok: true");
} catch (e) {
  console.log("store_ok: false");
  console.log("store_error:", JSON.stringify(err(e)));
}

const after = await balanceOf(client);
const actAfter = await activityCount(client);
console.log("stamp_after:", stamp());
console.log("balance_after:", after.base, "delta_base:", after.base - before.base);
console.log("activity_after:", actAfter, "delta:", actAfter - actBefore);
process.exit(0);
