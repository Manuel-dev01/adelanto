import { describe, expect, it } from "vitest";

import {
  DEFAULT_KEEPER_OPTIONS,
  type DecideInput,
  decideClaim,
  formatDuration,
  parseKeeperArgs,
  runKeeper,
  type StreamView,
  streamViews,
} from "./keeper.js";
import { MAX_CLAIM_STREAMS, type Stream, streamDatum } from "./adelanto/parts.js";

// Offline: the keeper's decision and its flags are pure.

const ME = "b2".repeat(28);
const OTHER = "c3".repeat(28);
const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

const stream = (over: Partial<StreamView> = {}): StreamView => ({
  id: "aaaaaaaaaa…#0",
  held: 500n,
  claimable: 100n,
  recoveryTime: NOW + 10 * 24 * HOUR,
  ...over,
});

const input = (over: Partial<DecideInput> = {}): DecideInput => ({
  now: NOW,
  lenderKey: ME,
  lien: { lenderKey: ME, debt: 300n },
  streams: [stream()],
  options: DEFAULT_KEEPER_OPTIONS,
  ...over,
});

describe("decideClaim", () => {
  it("skips an account with no lien", () => {
    const d = decideClaim(input({ lien: null }));
    expect(d).toMatchObject({ action: "skip", repay: 0n, warnings: [] });
    expect(d.reason).toMatch(/no open advance/);
  });

  it("skips a lien that belongs to another lender, even with pay past recovery", () => {
    const d = decideClaim(
      input({
        lien: { lenderKey: OTHER, debt: 300n },
        streams: [stream({ claimable: 500n, recoveryTime: NOW - HOUR })],
      }),
    );
    expect(d).toMatchObject({ action: "skip", repay: 0n, warnings: [] });
    expect(d.reason).toMatch(/another lender/);
  });

  it("skips when nothing is claimable", () => {
    const d = decideClaim(input({ streams: [stream({ claimable: 0n })] }));
    expect(d).toMatchObject({ action: "skip", repay: 0n });
    expect(d.reason).toMatch(/nothing to claim yet \(debt 300 tUSD\)/);
  });

  it("skips when the account has no streams left", () => {
    expect(decideClaim(input({ streams: [] }))).toMatchObject({ action: "skip", repay: 0n });
  });

  it("skips below the minimum, saying when the next recovery is", () => {
    const d = decideClaim(input({ streams: [stream({ claimable: 9n })] }));
    expect(d).toMatchObject({ action: "skip", repay: 9n, warnings: [] });
    expect(d.reason).toMatch(/9 tUSD to the lender .* under the minimum 10/);
    expect(d.reason).toMatch(/next recovery time is in 10\.0 days/);
  });

  it("claims at exactly the minimum", () => {
    const d = decideClaim(input({ streams: [stream({ claimable: 10n })] }));
    expect(d).toMatchObject({ action: "claim", repay: 10n });
    expect(d.reason).toMatch(/at least the minimum 10/);
  });

  it("claims above the minimum, summing streams", () => {
    const d = decideClaim(
      input({ streams: [stream({ claimable: 40n }), stream({ id: "b…#1", claimable: 60n })] }),
    );
    expect(d).toMatchObject({ action: "claim", repay: 100n });
  });

  it("counts only what goes to the lender: the repayment is capped by the debt", () => {
    const d = decideClaim(
      input({
        lien: { lenderKey: ME, debt: 5n },
        streams: [stream({ claimable: 400n })],
        options: { ...DEFAULT_KEEPER_OPTIONS, min: 50n },
      }),
    );
    // 5 is under the minimum, but it repays the whole debt and clears the lien.
    expect(d).toMatchObject({ action: "claim", repay: 5n });
    expect(d.reason).toMatch(/repays the whole debt/);
  });

  it("ignores negative claimable amounts", () => {
    const d = decideClaim(input({ streams: [stream({ claimable: -3n }), stream({ claimable: 12n })] }));
    expect(d).toMatchObject({ action: "claim", repay: 12n });
  });

  it("claims a small amount once a stream is within the recovery margin", () => {
    const d = decideClaim(input({ streams: [stream({ claimable: 2n, recoveryTime: NOW + 5 * HOUR })] }));
    expect(d).toMatchObject({ action: "claim", repay: 2n, warnings: [] });
    expect(d.reason).toMatch(/recovery time in 5\.0 h, within the 24\.0 h margin/);
  });

  it("claims at the edge of the margin, not just outside it", () => {
    const at = decideClaim(input({ streams: [stream({ claimable: 2n, recoveryTime: NOW + 24 * HOUR })] }));
    expect(at.action).toBe("claim");
    const outside = decideClaim(
      input({ streams: [stream({ claimable: 2n, recoveryTime: NOW + 24 * HOUR + 1 })] }),
    );
    expect(outside.action).toBe("skip");
  });

  it("respects a custom margin, and a zero margin turns the rule off before recovery", () => {
    const s = [stream({ claimable: 2n, recoveryTime: NOW + 30 * HOUR })];
    expect(decideClaim(input({ streams: s })).action).toBe("skip");
    expect(
      decideClaim(input({ streams: s, options: { ...DEFAULT_KEEPER_OPTIONS, marginMs: 48 * HOUR } })).action,
    ).toBe("claim");
    expect(
      decideClaim(
        input({
          streams: [stream({ claimable: 2n, recoveryTime: NOW + 1 })],
          options: { ...DEFAULT_KEEPER_OPTIONS, marginMs: 0 },
        }),
      ).action,
    ).toBe("skip");
  });

  it("does not let a near-recovery stream with nothing to claim force a small claim", () => {
    const d = decideClaim(
      input({
        streams: [
          stream({ id: "soon…#0", claimable: 0n, recoveryTime: NOW + HOUR }),
          stream({ id: "late…#0", claimable: 3n }),
        ],
      }),
    );
    expect(d.action).toBe("skip");
    expect(d.reason).toMatch(/next recovery time is in 1\.0 h/);
  });

  it("claims, and warns loudly, when a stream is already past its recovery time", () => {
    const d = decideClaim(
      input({
        streams: [stream({ id: "late…#0", held: 7n, claimable: 7n, recoveryTime: NOW - 3 * HOUR })],
        options: { ...DEFAULT_KEEPER_OPTIONS, marginMs: 0 },
      }),
    );
    expect(d).toMatchObject({ action: "claim", repay: 7n });
    expect(d.reason).toMatch(/late…#0 is past its recovery time/);
    expect(d.warnings).toHaveLength(1);
    expect(d.warnings[0]).toMatch(/passed its recovery time 3\.0 h ago: the employer can take back its 7 tUSD/);
  });

  it("treats a stream at exactly its recovery time as past it", () => {
    const d = decideClaim(input({ streams: [stream({ claimable: 1n, recoveryTime: NOW })] }));
    expect(d.action).toBe("claim");
    expect(d.warnings).toHaveLength(1);
  });

  it("still warns about a stream past recovery when the decision is skip", () => {
    const d = decideClaim(
      input({ streams: [stream({ held: 50n, claimable: 0n, recoveryTime: NOW - HOUR })] }),
    );
    expect(d.action).toBe("skip");
    expect(d.warnings).toHaveLength(1);
  });

  it("ignores streams that hold none of the lien's asset", () => {
    const d = decideClaim(input({ streams: [stream({ held: 0n, claimable: 0n, recoveryTime: NOW - HOUR })] }));
    expect(d).toMatchObject({ action: "skip", warnings: [] });
  });

  it("counts only the streams this claim spends, and says how many wait", () => {
    const d = decideClaim(
      input({
        streams: [
          stream({ id: "a…#0", claimable: 40n }),
          stream({ id: "b…#0", claimable: 8n, later: true }),
          stream({ id: "c…#0", claimable: 7n, later: true }),
        ],
      }),
    );
    expect(d).toMatchObject({ action: "claim", repay: 40n });
    expect(d.reason).toMatch(/; 2 more streams wait for the next claim$/);
    // What only a later claim could take does not make this one worth it.
    const small = decideClaim(input({ streams: [stream({ claimable: 4n }), stream({ claimable: 90n, later: true })] }));
    expect(small).toMatchObject({ action: "skip", repay: 4n });
  });

  it("names the asset it is given", () => {
    const d = decideClaim(input({ label: "lovelace", streams: [stream({ claimable: 20n })] }));
    expect(d.reason).toMatch(/20 lovelace to the lender/);
  });
});

describe("formatDuration", () => {
  it("uses hours, then days", () => {
    expect(formatDuration(90 * 60_000)).toBe("1.5 h");
    expect(formatDuration(47 * HOUR)).toBe("47.0 h");
    expect(formatDuration(72 * HOUR)).toBe("3.0 days");
  });
});

describe("parseKeeperArgs", () => {
  it("has defaults: loop every 5 minutes over every account", () => {
    expect(parseKeeperArgs([])).toEqual({
      once: false,
      intervalMs: 300_000,
      dryRun: false,
      accounts: "all",
      options: { min: 10n, marginMs: 24 * HOUR },
    });
  });

  it("reads every flag, with a space or an =", () => {
    expect(
      parseKeeperArgs([
        "--once",
        "--dry-run",
        "--interval",
        "60",
        "--min=25",
        "--margin",
        "1.5",
        "--accounts",
        "worker, lace",
        "--app=http://localhost:3000",
      ]),
    ).toEqual({
      once: true,
      intervalMs: 60_000,
      dryRun: true,
      accounts: ["worker", "lace"],
      app: "http://localhost:3000",
      options: { min: 25n, marginMs: 1.5 * HOUR },
    });
  });

  it("takes all among names as every account", () => {
    expect(parseKeeperArgs(["--accounts", "worker,all"]).accounts).toBe("all");
  });

  it("refuses bad values and unknown flags", () => {
    expect(() => parseKeeperArgs(["--interval", "0"])).toThrow(/--interval/);
    expect(() => parseKeeperArgs(["--interval"])).toThrow(/needs a value/);
    expect(() => parseKeeperArgs(["--min", "1.5"])).toThrow(/whole number/);
    expect(() => parseKeeperArgs(["--min", "-1"])).toThrow(/whole number/);
    expect(() => parseKeeperArgs(["--margin", "soon"])).toThrow(/--margin/);
    expect(() => parseKeeperArgs(["--accounts", ","])).toThrow(/--accounts/);
    expect(() => parseKeeperArgs(["--app", "not a url"])).toThrow(/--app/);
    expect(() => parseKeeperArgs(["--loop"])).toThrow(/Unknown keeper option "--loop"[\s\S]*usage: keeper/);
    expect(() => parseKeeperArgs(["worker"])).toThrow(/Unknown keeper option/);
  });
});

describe("runKeeper", () => {
  it("survives a pass that times out, logs it, and carries on", async () => {
    const stop = new AbortController();
    const lines: string[] = [];
    let passes = 0;
    await runKeeper({
      adelanto: {} as never,
      provider: {} as never,
      lender: {} as never,
      options: DEFAULT_KEEPER_OPTIONS,
      once: false,
      intervalMs: 1,
      signal: stop.signal,
      log: (line) => lines.push(line),
      accounts: async () => {
        passes += 1;
        if (passes === 1) throw new Error("timeout of 30000ms exceeded");
        stop.abort();
        return [];
      },
    });
    expect(passes).toBe(2);
    expect(lines).toContain("keeper pass failed: timeout of 30000ms exceeded");
  });
});

describe("streamViews", () => {
  it("marks the streams the claim leaves for later, the smallest releases", () => {
    const unit = "07".repeat(28) + "74555344";
    const lien = { lenderKey: ME, lenderAddress: "addr_lender", debt: 1_000n, policyId: "07".repeat(28), assetName: "74555344" };
    const state = { ownerAddress: "addr_owner", lien };
    const streams: Stream[] = Array.from({ length: MAX_CLAIM_STREAMS + 2 }, (_, i) => ({
      utxo: {
        input: { txHash: (i + 1).toString(16).padStart(64, "0"), outputIndex: 0 },
        output: {
          address: "addr_test1",
          amount: [
            { unit: "lovelace", quantity: "2000000" },
            { unit, quantity: String(10 + i) },
          ],
        },
      },
      datum: streamDatum({
        accountHash: "d4".repeat(28),
        employerKey: OTHER,
        policyId: "07".repeat(28),
        assetName: "74555344",
        total: BigInt(10 + i),
        startTime: 0,
        endTime: 1_000,
        recoveryTime: 2_000,
        networkId: 0,
      }),
    }));
    const views = streamViews(lien, state, streams, 1_000);
    // Each releases all it holds (10, 11, ...): the two smallest wait.
    expect(views.filter((v) => v.later).map((v) => v.claimable)).toEqual([10n, 11n]);
    const d = decideClaim(input({ lien, streams: views, options: { ...DEFAULT_KEEPER_OPTIONS, marginMs: 0 } }));
    const spent = views.filter((v) => !v.later).reduce((sum, v) => sum + v.claimable, 0n);
    expect(d).toMatchObject({ action: "claim", repay: spent });
    expect(d.reason).toMatch(/2 more streams wait/);
  });
});
