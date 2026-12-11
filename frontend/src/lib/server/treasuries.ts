import { treasuryScripts, type TreasuryDeployment } from "adelanto-off-chain";

import type { TreasuryDeploymentJson, TreasuryRecord } from "../types";
import { checkLabel, checkTreasuryDeployment } from "../validate";
import { publicConfig } from "./config";
import { read } from "./store";

// The treasury registry on the server. Like a Pay Account, a treasury is
// derived from parameters (its seeds among them) that nothing on chain
// indexes, so the employer's browser registers them here after creating it.
// The id and address are always computed here, never taken from a request.

/** The wallet script hash and address of a treasury on the configured network. */
export function deriveTreasury(deployment: TreasuryDeploymentJson): { id: string; address: string } {
  const scripts = treasuryScripts(deployment as TreasuryDeployment, publicConfig().networkId);
  return { id: scripts.walletHash, address: scripts.address };
}

/** Treasuries from ADELANTO_TREASURIES ({"name": TreasuryDeployment}); bad entries are skipped. */
function envTreasuries(): TreasuryRecord[] {
  const raw = (process.env.ADELANTO_TREASURIES ?? "").trim();
  if (raw === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn("ADELANTO_TREASURIES is not valid JSON; ignored");
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  return Object.entries(parsed).flatMap(([name, value]) => {
    const deployment = checkTreasuryDeployment(value);
    const label = checkLabel(name, "treasury");
    if (!deployment.ok || !label.ok) {
      console.warn(`ADELANTO_TREASURIES: skipped "${name}"`);
      return [];
    }
    const { id, address } = deriveTreasury(deployment.value);
    return [{ id, address, label: label.value, deployment: deployment.value, source: "env" as const, createdAt: 0 }];
  });
}

/** Every registered treasury: the store's, then those from the environment. */
export async function listTreasuries(): Promise<TreasuryRecord[]> {
  const data = await read();
  const stored: TreasuryRecord[] = (data.treasuries ?? []).map((t) => ({ ...t, source: "store" }));
  const known = new Set(stored.map((t) => t.id));
  return [...stored, ...envTreasuries().filter((t) => !known.has(t.id))];
}
