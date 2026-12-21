// Phase-1 spike: baseline snapshot + measurement helpers.
// Reads T3N_API_KEY from .env / environment only. Never prints key material.
import {
  T3nClient, setEnvironment, loadWasmComponent, resolveTrustAnchor,
  eth_get_address, metamask_sign, createEthAuthInput, formatTokens,
  getNodeUrl, createUsageReportClientFromSession,
} from "@terminal3/t3n-sdk";

setEnvironment("testnet");

const KEY = process.env.T3N_API_KEY!;
export const wasmComponent = await loadWasmComponent();
export const address = eth_get_address(KEY);

/** Build + authenticate a session for an arbitrary T3N key. Never logs the key. */
export async function makeClientForKey(key: string) {
  const addr = eth_get_address(key);
  const c = new T3nClient({
    trustAnchor: await resolveTrustAnchor("testnet"),
    wasmComponent,
    handlers: { EthSign: metamask_sign(addr, undefined, key) },
  });
  await c.handshake();
  const did = await c.authenticate(createEthAuthInput(addr));
  return { client: c, did: did.value };
}

export async function makeClient() {
  return makeClientForKey(KEY);
}

/**
 * Second human identity. Its key lives ONLY in .env.spike (git-ignored, mode 600)
 * and is written there by Bimo. This helper refuses to run while it is empty and
 * never prints or returns the value.
 */
export function secondKey(): string {
  const k = process.env.T3N_API_KEY_SPIKE ?? "";
  if (!k.trim()) {
    console.error(
      "\nSTOP: T3N_API_KEY_SPIKE is empty.\n" +
        "Bimo: sign in at https://www.terminal3.io/claim-page with a DIFFERENT work email,\n" +
        "copy the developer key, and paste it into my-t3n-app/.env.spike after\n" +
        'T3N_API_KEY_SPIKE= (no quotes). File is already chmod 600 and git-ignored.\n' +
        "Do not paste it in chat. Re-run after saving.\n",
    );
    process.exit(2);
  }
  // Gate: the key in .env.spike MUST resolve to a different account than the tenant.
  // Compared by derived Ethereum address; neither key is printed.
  if (eth_get_address(k) === address) {
    console.error(
      "\nSTOP: T3N_API_KEY_SPIKE resolves to the SAME identity as T3N_API_KEY\n" +
        "(same derived address, hence the same did:t3n). That is not a second human identity.\n" +
        "Bimo: open https://www.terminal3.io/claim-page in a fresh/incognito window and sign in\n" +
        "with a DIFFERENT work email than the one used for the tenant. Copy the new developer\n" +
        "key shown once, and replace the value after T3N_API_KEY_SPIKE= in .env.spike.\n" +
        "If you already used a different email and still got this key, tell me (do not paste the key).\n",
    );
    process.exit(3);
  }
  return k;
}

export function err(e: unknown) {
  const x = e as any;
  return {
    name: x?.name,
    message: x?.message,
    status: x?.status,
    reason: x?.reason,
    request_id: x?.requestId ?? x?.request_id,
    detail: x?.detail,
  };
}

export const ORG_DID = process.env.ORG_DID!;
export const AGENT_DID = process.env.AGENT_DID!;
export const CONTRACT_ID = Number(process.env.CONTRACT_ID!);
// z-namespace uses the TENANT DID suffix (Phase 0 registered it as z:<tenant-tid>:vault).
// Docs: https://docs.terminal3.io/t3n/how-t3n-works/z-namespace.md
export const CONTRACT_NAME = "z:761ddd841b74b45e4d44cb31bf470e813b604f77:vault";

export function stamp(): string {
  const now = new Date();
  const wib = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).format(now).replace(",", "");
  return `${now.toISOString()} UTC | ${wib} WIB`;
}

export async function balanceOf(client: T3nClient) {
  const b = await client.getBalance();
  return { base: Number(b.available), fmt: formatTokens(b.available) };
}

export async function activityCount(client: T3nClient): Promise<number> {
  let cursor: number | undefined, n = 0;
  do {
    const p: any = await client.getActivityLog({ limit: 1000, ...(cursor !== undefined && { before_seq: cursor }) });
    n += p.entries.length;
    cursor = p.next_seq ?? undefined;
  } while (cursor !== undefined);
  return n;
}

export function dayWindowUtc(isoDate: string) {
  const fromMs = Date.parse(`${isoDate}T00:00:00Z`);
  return { fromMs, toMs: fromMs + 86_400_000 };
}

export async function usageSnapshot(client: T3nClient, isoDate = new Date().toISOString().slice(0, 10)) {
  const usage = createUsageReportClientFromSession(client, getNodeUrl());
  const { fromMs, toMs } = dayWindowUtc(isoDate);
  const out: Record<string, unknown> = { window_from_ms: fromMs, window_to_ms: toMs, window_utc_day: isoDate };
  try {
    const wf = await usage.getOrgWorkflowExecutionsForWindow(ORG_DID, fromMs, toMs);
    out.workflow_executions = wf;
  } catch (e: any) { out.workflow_executions_error = e?.message ?? String(e); }
  try {
    const ac = await usage.getOrgActivityCountForWindow(ORG_DID, fromMs, toMs);
    out.activity_count_window = ac;
  } catch (e: any) { out.activity_count_window_error = e?.message ?? String(e); }
  try {
    const rep = await usage.getOrgUsageReport({ orgDid: ORG_DID, fromMs, toMs });
    out.usage_report_schema = {
      top_level_fields: Object.keys(rep).sort(),
      status: rep.status,
      report_id: rep.report_id,
      truncated: rep.truncated,
      has_report_b64: typeof rep.report_b64 === "string" && rep.report_b64.length > 0,
      signature_fields: rep.signature && typeof rep.signature === "object" ? Object.keys(rep.signature as object).sort() : null,
    };
  } catch (e: any) { out.usage_report_error = e?.message ?? String(e); }
  return out;
}

export async function report(tag: string, client: T3nClient) {
  const b = await balanceOf(client);
  console.log(`[${tag}] stamp=${stamp()} balance_base=${b.base} fmt=${b.fmt}`);
  return b;
}
