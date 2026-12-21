// Diagnostic — the node's own delegation verdict for (agent, contract, pii_did=second).
// Docs: https://docs.terminal3.io/developers/adk/get-started/member-delegation#org-delegation-—-the-second-edge
import { getNodeUrl, discoverCheckDelegation, discoverWhoami } from "@terminal3/t3n-sdk";
import { CONTRACT_NAME, AGENT_DID } from "./lib.ts";

const SECOND_DID = process.env.SPIKE_SECOND_DID!;
const opts = { baseUrl: getNodeUrl(), apiKey: process.env.AGENT_API_KEY! };
console.log("whoami:", JSON.stringify(await discoverWhoami(opts)));
const verdict = await discoverCheckDelegation(opts, {
  contract: CONTRACT_NAME,
  pii_did: SECOND_DID,
  functions: ["check"],
  scopes: [],
});
console.log("verdict:", JSON.stringify(verdict));
