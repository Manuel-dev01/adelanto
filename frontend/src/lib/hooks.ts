"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { Params } from "adelanto-off-chain";

import { type Chain, explorerTx, fetchParams, loadChain } from "./chain";
import { errorMessage } from "./errors";

/** The chain client, once loaded. */
export function useChain(): { chain: Chain | null; error: string | null } {
  const [chain, setChain] = useState<Chain | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadChain().then(
      (c) => live && setChain(c),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, []);
  return { chain, error };
}

/** The local clock, ticking every `ms`. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

export type Loaded<T> = {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** Load again; settles once that load has finished, whatever its outcome. */
  reload: () => Promise<void>;
};

/** Run `load` when its inputs change (and on `reload`); null input skips it. */
export function useLoad<T>(load: (() => Promise<T>) | null, deps: unknown[]): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  // Callers of `reload` waiting for the load it starts.
  const waiting = useRef<(() => void)[]>([]);
  const settle = () => {
    const done = waiting.current;
    waiting.current = [];
    for (const resolve of done) resolve();
  };
  useEffect(() => {
    if (load === null) {
      setData(null);
      settle();
      return;
    }
    let live = true;
    setLoading(true);
    load().then(
      (d) => {
        if (!live) return;
        setData(d);
        setError(null);
        setLoading(false);
        settle();
      },
      (e) => {
        if (!live) return;
        setError(errorMessage(e));
        setLoading(false);
        settle();
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version, load === null]);
  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiting.current.push(resolve);
        setVersion((v) => v + 1);
      }),
    [],
  );
  return { data, error, loading, reload };
}

/** Run `action`, trying again after each of `delays` (ms) while it fails; throws the last error. */
export async function withRetry<T>(action: () => Promise<T>, delays: number[] = [1_000, 3_000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (attempt >= delays.length) throw error;
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
}

/** How often a failed protocol-settings read is tried again. */
export const SETTINGS_RETRY_MS = 15_000;

/**
 * The protocol settings, read with retries. A read that still fails is tried
 * again every SETTINGS_RETRY_MS until one works, and `reload` (Refresh, Retry)
 * reads them again at once; the last good value is kept meanwhile.
 */
export function useSettings(chain: Chain | null): Loaded<Params> {
  const params = useLoad(chain ? () => withRetry(() => fetchParams(chain)) : null, [chain]);
  const { error, reload } = params;
  useEffect(() => {
    if (error === null) return;
    const timer = setInterval(() => void reload(), SETTINGS_RETRY_MS);
    return () => clearInterval(timer);
  }, [error, reload]);
  return params;
}

export type TxState =
  | { phase: "idle" }
  | { phase: "working"; label: string }
  | { phase: "submitted"; label: string; txHash: string; url: string }
  | { phase: "confirmed"; label: string; txHash: string; url: string }
  /** Submitted, but not seen in a block before the app stopped looking. */
  | { phase: "unseen"; label: string; txHash: string; url: string }
  | { phase: "error"; label: string; message: string };

/** How the app follows a submitted transaction. Tests shorten these. */
export const txTiming = {
  /** Between two looks for the transaction. */
  pollMs: 5_000,
  /** When to stop looking and say it was not seen. */
  giveUpMs: 5 * 60_000,
  /** The longest the page's reload after a transaction keeps its actions disabled. */
  reloadCapMs: 30_000,
};

/**
 * Look for `txHash` every `pollMs` until it is seen or `giveUpMs` has passed.
 * A failed look counts as not seen yet.
 */
export async function waitForTx(
  fetchTxInfo: (hash: string) => Promise<unknown>,
  txHash: string,
  timing: { pollMs: number; giveUpMs: number } = txTiming,
): Promise<boolean> {
  const deadline = Date.now() + timing.giveUpMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, timing.pollMs));
    const seen = await fetchTxInfo(txHash).then(
      () => true,
      () => false,
    );
    if (seen) return true;
  }
  return false;
}

/**
 * Is an action still in progress? From building until the transaction is
 * confirmed (or given up on) and the page has read the chain again, so its
 * buttons are not offered on figures from before the transaction.
 */
export function txBusy(state: TxState, reloading: boolean): boolean {
  return state.phase === "working" || state.phase === "submitted" || reloading;
}

/**
 * One transaction action at a time: build, sign, submit, then wait until the
 * provider sees it in a block and call `onConfirmed` (which may return a
 * promise: the action stays busy until it settles). If the transaction is not
 * seen in time, the state says so and `onConfirmed` runs anyway, to reload.
 */
export function useTx(onConfirmed?: () => unknown) {
  const [state, setState] = useState<TxState>({ phase: "idle" });
  const [reloading, setReloading] = useState(false);
  const confirmedRef = useRef(onConfirmed);
  confirmedRef.current = onConfirmed;

  const run = useCallback(async (label: string, action: () => Promise<string>) => {
    setState({ phase: "working", label });
    let txHash: string;
    let chain: Chain;
    try {
      chain = await loadChain();
      txHash = await action();
    } catch (error) {
      setState({ phase: "error", label, message: errorMessage(error) });
      return;
    }
    const url = explorerTx(chain.config, txHash);
    setState({ phase: "submitted", label, txHash, url });
    const seen = await waitForTx((hash) => chain.provider.fetchTxInfo(hash), txHash);
    setReloading(true);
    setState({ phase: seen ? "confirmed" : "unseen", label, txHash, url });
    try {
      await Promise.race([
        Promise.resolve(confirmedRef.current?.()),
        new Promise((r) => setTimeout(r, txTiming.reloadCapMs)),
      ]);
    } catch {
      // The reload shows its own errors.
    } finally {
      setReloading(false);
    }
  }, []);

  const fail = useCallback((label: string, error: unknown) => {
    setState({ phase: "error", label, message: errorMessage(error) });
  }, []);

  const reset = useCallback(() => setState({ phase: "idle" }), []);
  const busy = txBusy(state, reloading);
  return { state, run, fail, reset, busy };
}
