import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createProvider, waitForTx } from "./node.js";
import { PROVIDER_TIMEOUT_MS } from "./strict-provider.js";

// A provider that accepts connections and never answers: nothing may hang.

let server: Server;
let url: string;
const sockets: Socket[] = [];

beforeAll(async () => {
  server = createServer((socket) => void sockets.push(socket)).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  for (const s of sockets) s.destroy();
  server.close();
});

describe("chain provider timeouts", () => {
  it("gives every provider client a request timeout", () => {
    for (const provider of [
      createProvider({ kind: "blockfrost", projectId: "x", url }),
      createProvider({ kind: "koios", network: "preprod" }),
      createProvider({ kind: "yaci", url }),
    ]) {
      const client = (provider as unknown as { _axiosInstance: { defaults: { timeout?: number } } })._axiosInstance;
      expect(client.defaults.timeout).toBe(PROVIDER_TIMEOUT_MS);
    }
  });

  it("waitForTx gives up at its deadline though the provider never answers", async () => {
    const provider = createProvider({ kind: "blockfrost", projectId: "x", url });
    const started = Date.now();
    await expect(waitForTx(provider, "00".repeat(32), undefined, 1_500)).rejects.toThrow(/not confirmed in time/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
