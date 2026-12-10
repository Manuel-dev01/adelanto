import { publicConfig } from "@/lib/server/config";
import { handle, json } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Public configuration only: network, provider kind, Settings deployment, tUSD unit. */
export function GET() {
  return handle(async () => json(publicConfig()));
}
