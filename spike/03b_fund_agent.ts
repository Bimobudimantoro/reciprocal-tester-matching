// Step 4b — one-time agent top-up approved by Bimo: exactly 10 credits via fundAgent.
// Docs: https://docs.terminal3.io/developers/adk/get-started/create-organisation
import { toBaseUnits } from "@terminal3/t3n-sdk";
import { makeClient, stamp, balanceOf, err, AGENT_DID } from "./lib.ts";

// One-time spend, explicitly approved by Bimo (2026-12-21). Refuses to re-run without the flag.
if (!process.argv.includes("--confirm-agent-fund-10")) {
  console.error("Refusing: this moves 10 credits from the tenant balance to the agent. Run once with --confirm-agent-fund-10.");
  process.exit(2);
}
const amount = toBaseUnits(10);
console.log("stamp_before:", stamp());
console.log("agent_did:", AGENT_DID);
console.log("amount_base_units:", amount);
const { client } = await makeClient();
const before = await balanceOf(client);
console.log("tenant_balance_before:", before.base, before.fmt);
try {
  await client.fundAgent(AGENT_DID, amount);
  console.log("fund_ok: true");
} catch (e) {
  console.log("fund_ok: false");
  console.log("fund_error:", JSON.stringify(err(e)));
}
const after = await balanceOf(client);
console.log("tenant_balance_after:", after.base, after.fmt);
console.log("tenant_delta_base:", after.base - before.base);
console.log("stamp_after:", stamp());
process.exit(0);
