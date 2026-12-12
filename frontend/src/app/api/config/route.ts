import { publicConfig } from "@/lib/server/config";
import { demoEnabled } from "@/lib/server/demo";
import { handle, json } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Public configuration only: network, provider kind, Settings deployment, tUSD unit, and whether a demo wallet is set up. */
export function GET() {
  return handle(async () => json({ ...publicConfig(), demo: demoEnabled() }));
}
