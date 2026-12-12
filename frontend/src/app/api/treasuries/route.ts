import { handle, json } from "@/lib/server/http";
import { readSigned, requireSigner } from "@/lib/server/signed";
import { LIMITS, RequestError, update } from "@/lib/server/store";
import { deriveTreasury, listTreasuries } from "@/lib/server/treasuries";
import { checkLabel, checkTreasuryDeployment, isHex } from "@/lib/validate";

// The treasury registry: the parameters of each employer treasury created in
// this app, so the page can find it again (nothing on chain indexes them).
// Registering is signed by the treasury's employer key (its admin, and the
// key the registry is listed by); see lib/server/signed.ts.

export const dynamic = "force-dynamic";

/** Every registered treasury, optionally only those of `?employer=<key hash>`. */
export function GET(request: Request) {
  return handle(async () => {
    const employer = new URL(request.url).searchParams.get("employer");
    const treasuries = await listTreasuries();
    return json({
      treasuries: employer ? treasuries.filter((t) => t.deployment.employerKeyHash === employer) : treasuries,
    });
  });
}

/** Register a treasury: `{ deployment, label?, createTxHash?, auth }`, signed by its employer. The id is derived here. */
export function POST(request: Request) {
  return handle(async () => {
    const { body, signer } = await readSigned(request, "/api/treasuries", { action: "register-treasury" });
    const deployment = checkTreasuryDeployment(body.deployment);
    if (!deployment.ok) throw new RequestError(deployment.error);
    requireSigner(
      signer,
      [deployment.value.employerKeyHash],
      "Only the treasury's employer can list it. Connect the wallet that created it.",
    );
    const label = checkLabel(body.label, "Payroll treasury");
    if (!label.ok) throw new RequestError(label.error);
    const createTxHash = body.createTxHash;
    if (createTxHash !== undefined && !isHex(createTxHash, 32)) {
      throw new RequestError("createTxHash must be a 32-byte hash in hex");
    }
    const { id, address } = deriveTreasury(deployment.value);
    const record = await update((data) => {
      data.treasuries ??= [];
      const existing = data.treasuries.find((t) => t.id === id);
      if (existing) return existing;
      const employer = deployment.value.employerKeyHash;
      if (data.treasuries.filter((t) => t.deployment.employerKeyHash === employer).length >= LIMITS.treasuriesPerEmployer) {
        throw new RequestError(`A wallet can list at most ${LIMITS.treasuriesPerEmployer} treasuries here`, 429);
      }
      if (data.treasuries.length >= LIMITS.treasuries) throw new RequestError("The registry is full", 507);
      const created = {
        id,
        address,
        label: label.value,
        deployment: deployment.value,
        createdAt: Date.now(),
        ...(createTxHash ? { createTxHash: createTxHash as string } : {}),
      };
      data.treasuries.push(created);
      return created;
    });
    return json({ treasury: { ...record, source: "store" } }, 201);
  });
}
