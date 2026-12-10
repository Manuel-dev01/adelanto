"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { type Chain, explorerTx, loadChain } from "./chain";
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
  reload: () => void;
};

/** Run `load` when its inputs change (and on `reload`); null input skips it. */
export function useLoad<T>(load: (() => Promise<T>) | null, deps: unknown[]): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (load === null) {
      setData(null);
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
      },
      (e) => {
        if (!live) return;
        setError(errorMessage(e));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version, load === null]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { data, error, loading, reload };
}

export type TxState =
  | { phase: "idle" }
  | { phase: "working"; label: string }
  | { phase: "submitted"; label: string; txHash: string; url: string }
  | { phase: "confirmed"; label: string; txHash: string; url: string }
  | { phase: "error"; label: string; message: string };

/**
 * One transaction action at a time: build, sign, submit, then wait until the
 * provider sees it in a block and call `onConfirmed`.
 */
export function useTx(onConfirmed?: () => void) {
  const [state, setState] = useState<TxState>({ phase: "idle" });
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
    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5_000));
      const seen = await chain.provider.fetchTxInfo(txHash).then(
        () => true,
        () => false,
      );
      if (seen) {
        setState({ phase: "confirmed", label, txHash, url });
        confirmedRef.current?.();
        return;
      }
    }
  }, []);

  const fail = useCallback((label: string, error: unknown) => {
    setState({ phase: "error", label, message: errorMessage(error) });
  }, []);

  const reset = useCallback(() => setState({ phase: "idle" }), []);
  const busy = state.phase === "working";
  return { state, run, fail, reset, busy };
}
