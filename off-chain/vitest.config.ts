import { defineConfig } from "vitest/config";

// The devnet integration tests (*.integration.test.ts) fund their wallets from
// one Yaci faucet, which fails top-ups sent at the same time ("Topup failed").
// Run test files one after another; the unit tests take seconds either way.
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
