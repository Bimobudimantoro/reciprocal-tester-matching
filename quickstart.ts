import {
  T3nClient,
  setEnvironment,
  loadWasmComponent,
  resolveTrustAnchor,
  eth_get_address,
  metamask_sign,
  createEthAuthInput,
} from "@terminal3/t3n-sdk";

setEnvironment("testnet"); // the public SDK defaults to testnet — set it explicitly so your target cluster is unambiguous (and switch to "production" when you go live)

const T3N_API_KEY = process.env.T3N_API_KEY!;
const wasmComponent = await loadWasmComponent(); // all crypto runs inside this component
const address = eth_get_address(T3N_API_KEY);

const t3n = new T3nClient({
  // Verifies you're really talking to a genuine T3N enclave, not just
  // whatever the server claims — see "Verify the trust anchor" below.
  // Node URL comes from setEnvironment above.
  trustAnchor: await resolveTrustAnchor("testnet"),
  wasmComponent,
  handlers: {
    EthSign: metamask_sign(address, undefined, T3N_API_KEY),
  },
});

await t3n.handshake();
const did = await t3n.authenticate(createEthAuthInput(address));
const tenantDid = did.value; // did:t3n:... — you'll reuse this exact variable in every later step

console.log("Connected as:", tenantDid);

import { TenantClient, getNodeUrl } from "@terminal3/t3n-sdk";

const tenant = new TenantClient({
  t3n,                    // the T3nClient you already authenticated in Quickstart
  baseUrl: getNodeUrl(),  // the active node from setEnvironment()
  tenantDid,               // did.value from Quickstart — never hardcode
});

await tenant.tenant.me(); // throws if something's wrong; confirms the client actually works
console.log("TenantClient ready.");

let orgDid = process.env.ORG_DID;
if (!orgDid) {
  const existingOrgs = (await t3n.myOrgs()).map((d) => d.value);
  console.log("Existing organisations:", existingOrgs);
  if (existingOrgs.length > 0) {
    orgDid = existingOrgs[0];
    console.log(`Reusing organisation ${orgDid}`);
  } else {
    orgDid = (await t3n.createOrganisation("My Project")).value;
    console.log(`Created organisation ${orgDid}`);
  }
}
console.log("ORG_DID:", orgDid);

import { appendFileSync, chmodSync } from "fs";

let agentDid = process.env.AGENT_DID;
if (!agentDid) {
  const agent = await t3n.createAgent(orgDid, "Vault Checker");
  agentDid = agent.agentDid.value;
  // AGENT_API_KEY is shown once and is a secret: persist it to the git-ignored
  // .env only, never to stdout or the repository.
  appendFileSync(".env", `AGENT_DID=${agentDid}\nAGENT_API_KEY=${agent.apiKey}\n`);
  chmodSync(".env", 0o600);
  console.log(`Created agent ${agentDid} — AGENT_DID and AGENT_API_KEY written to .env (not printed)`);
} else {
  console.log(`Reusing agent ${agentDid}`);
}
console.log("AGENT_DID:", agentDid);

import { toBaseUnits } from "@terminal3/t3n-sdk";

if (process.argv.includes("--fund-agent")) {
  await t3n.fundAgent(agentDid, toBaseUnits(5)); // 5 credits, from own balance
  console.log(`Funded ${agentDid} with 5 credits`);
}

import { createOrgDataClientFromSession, formatTokens } from "@terminal3/t3n-sdk";

const orgData = createOrgDataClientFromSession(t3n, getNodeUrl());
const { agents } = await orgData.listAgents({ orgDid });
console.log("Agents:", agents.map((a) => `${a.name} (${a.did})`));

const myBalance = await t3n.getBalance();
console.log("Own balance:", formatTokens(myBalance.available), "available /", formatTokens(myBalance.reserved), "reserved");

import { readFile } from "fs/promises";

// Path to the .wasm file INSIDE your cloned agent-vault-starter folder,
// relative to quickstart.ts. Adjust this if you cloned it somewhere else.
const WASM_PATH = "../agent-vault-starter/target/wasm32-wasip2/release/agent_vault_starter.wasm";
const CONTRACT_TAIL = "vault";
const CONTRACT_VERSION = "0.1.0";

const tenantId = tenantDid.slice("did:t3n:".length);
const contractName = `z:${tenantId}:${CONTRACT_TAIL}`;

if (process.argv.includes("--register")) {
  let contractId: number | undefined = process.env.CONTRACT_ID ? Number(process.env.CONTRACT_ID) : undefined;
  try {
    const result = await tenant.contracts.register({
      tail: CONTRACT_TAIL,
      version: CONTRACT_VERSION,
      wasm: await readFile(WASM_PATH),
    });
    contractId = result.contract_id; // numeric — needed for the map ACL below, and shown only here
    // CONTRACT_ID is not a secret but is not retrievable later: persist it for future sessions.
    appendFileSync(".env", `CONTRACT_ID=${contractId}\n`);
    chmodSync(".env", 0o600);
    console.log(`registered ${contractName} as contract id ${contractId} — saved to .env as CONTRACT_ID`);
  } catch (err) {
    // Safe to re-run: this version is already registered, so there's nothing to do.
    if (!/not higher than current version/i.test(String((err as Error).message))) throw err;
    console.log(`${contractName} ${CONTRACT_VERSION} is already registered. To register a new build, raise CONTRACT_VERSION.`);
  }

  if (contractId !== undefined) {
    // Private map, readable and writable only by this contract id.
    const acl = { writers: { only: [contractId] }, readers: { only: [contractId] } }; // readers is REQUIRED — the KV governor defaults to deny
    try {
      await tenant.maps.create({ tail: "vault", visibility: "private", ...acl });
      console.log(`created map z:${tenantId}:vault for contract id ${contractId}`);
    } catch (err) {
      // The map is left over from an earlier registration: point it at the new contract id.
      if (!/already.?exists/i.test(String((err as Error).message))) throw err;
      await tenant.maps.update("vault", acl);
      console.log(`map z:${tenantId}:vault already existed — now granted to contract id ${contractId}`);
    }
  }
}

import { getContractVersion, fanOutGrant, invoke, type BoundGrant } from "@terminal3/t3n-sdk";

const contractVersion = await getContractVersion(getNodeUrl(), contractName);

if (process.argv.includes("--store")) {
  const customer = JSON.parse(await readFile("customer.json", "utf8"));
  const stored = await t3n.executeAndDecode({
    contract_id: contractName,
    contract_version: contractVersion,
    function_name: "store",
    input: customer,
  });
  console.log("store:", JSON.stringify(stored)); // { stored: true }
}

if (process.argv.includes("--grant")) {
  await t3n.updateMemberDelegation(
    fanOutGrant<BoundGrant>(
      {
        grantee: agentDid,          // the agent from Create Your Organisation
        contract_id: contractName,  // z:<tid>:vault
        scopes: [],                 // the vault reads only its own map, no profile paths
        allowed_hosts: [],          // the vault makes no outbound calls
      },
      ["check"],                    // one function; store and forget stay off-limits
    ),
  );
  console.log(`granted ${agentDid} → ${contractName}:check`);
}

if (process.argv.includes("--check")) {
  const result = await invoke({
    baseUrl: getNodeUrl(),
    apiKey: process.env.AGENT_API_KEY!,       // the agent's own credential — never your T3N_API_KEY
    request: {
      contract_id: contractName,
      contract_version: contractVersion,
      function_name: "check",
      pii_did: tenantDid,                     // the customer this call is for — you, here
      input: {
        rules: {
          min_age: 18,
          residency_in: ["GB", "IE"],
          kyc_verified: true,
          id_not_expired: true,
          min_monthly_income_cents: 300000,   // £3,000.00
          account_open_min_months: 12,
        },
      },
    },
  });
  console.log("check:", JSON.stringify(result));
}

if (process.argv.includes("--try-store")) {
  try {
    await invoke({
      baseUrl: getNodeUrl(),
      apiKey: process.env.AGENT_API_KEY!,
      request: { contract_id: contractName, contract_version: contractVersion, function_name: "store", pii_did: tenantDid, input: {} },
    });
    console.log("unexpected: store succeeded");
  } catch (err) {
    console.log("store refused, as expected:", (err as Error).message);
  }
}

if (process.argv.includes("--log")) {
  const page = await t3n.getActivityLog({ limit: 20, custom: { vault_op: "check" } });
  for (const e of page.entries) {
    console.log(e.caller_type, e.actor, "for", e.on_behalf_of, e.function, e.outcome, JSON.stringify(e.custom));
  }
}
