"use client";

import type { Cip30WalletApi } from "@meshsdk/core";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { loadChain } from "./chain";
import { errorMessage } from "./errors";
import { withLiveUtxos } from "./live-utxos";

// A thin CIP-30 layer over window.cardano: list the injected wallets,
// enable one, check its network, and read its address and balance. The
// enabled api itself is what Mesh signs and pays with.

type Injected = {
  name?: string;
  icon?: string;
  apiVersion?: string;
  enable: () => Promise<Cip30WalletApi>;
  isEnabled?: () => Promise<boolean>;
};

export type WalletInfo = { id: string; name: string; icon?: string };

export type ConnectedWallet = WalletInfo & {
  api: Cip30WalletApi;
  /** Change address, bech32. */
  address: string;
  /** Payment key hash of the change address. */
  keyHash: string;
};

export type Balance = { lovelace: bigint; tusd: bigint };

type WalletContextValue = {
  available: WalletInfo[];
  wallet: ConnectedWallet | null;
  balance: Balance | null;
  connecting: boolean;
  error: string | null;
  connect: (id: string) => Promise<void>;
  disconnect: () => void;
  refreshBalance: () => Promise<void>;
};

const WalletContext = createContext<WalletContextValue | null>(null);

const STORAGE_KEY = "adelanto.wallet";

/** How a failed balance read starts its error, so a later good read can clear it. */
const BALANCE_ERROR = "Balance: ";

function injected(): Record<string, Injected> {
  const found: Record<string, Injected> = {};
  const cardano =
    typeof window === "undefined"
      ? undefined
      : (window as unknown as { cardano?: Record<string, unknown> }).cardano;
  for (const [id, value] of Object.entries(cardano ?? {})) {
    const w = value as Injected;
    if (typeof w === "object" && w !== null && typeof w.enable === "function" && typeof w.name === "string") {
      found[id] = w;
    }
  }
  return found;
}

function remember(id: string | null) {
  try {
    if (id === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage may be unavailable (private mode); reconnecting is a convenience.
  }
}

function remembered(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [available, setAvailable] = useState<WalletInfo[]>([]);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [balance, setBalance] = useState<Balance | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Wallet extensions inject window.cardano a little after the page loads.
  useEffect(() => {
    const scan = () =>
      setAvailable(
        Object.entries(injected()).map(([id, w]) => ({ id, name: w.name ?? id, icon: w.icon })),
      );
    scan();
    const timers = [300, 1000, 2500].map((ms) => setTimeout(scan, ms));
    return () => timers.forEach(clearTimeout);
  }, []);

  const readBalance = useCallback(async (w: ConnectedWallet) => {
    const chain = await loadChain();
    const { utxos } = await chain.adelanto.builder.readPayer(w.api);
    let lovelace = 0n;
    let tusd = 0n;
    for (const u of utxos) {
      lovelace += u.value.lovelace;
      tusd += u.value[chain.config.tusdUnit] ?? 0n;
    }
    setBalance({ lovelace, tusd });
    // A read that works clears an earlier failed one's banner.
    setError((e) => (e?.startsWith(BALANCE_ERROR) ? null : e));
  }, []);

  const connect = useCallback(
    async (id: string) => {
      setConnecting(true);
      setError(null);
      try {
        const source = injected()[id];
        if (source === undefined) throw new Error(`Wallet "${id}" is not installed in this browser`);
        const raw = await source.enable();
        const chain = await loadChain();
        const networkId = await raw.getNetworkId();
        if (networkId !== chain.config.networkId) {
          throw new Error(
            chain.config.networkId === 0
              ? `${source.name} is on mainnet. Switch it to the ${chain.config.network} test network and connect again.`
              : `${source.name} is on a test network. Switch it to mainnet and connect again.`,
          );
        }
        const { keyHash, address } = await chain.offchain.walletKeyHash(raw);
        // Offer only coins the chain still holds: wallets can lag a block or two.
        const { cst } = chain.mesh;
        const api = withLiveUtxos(raw, address, {
          parse: (cbor) => {
            const u = cst.fromTxUnspentOutput(cst.deserializeTxUnspentOutput(cbor));
            return { ref: `${u.input.txHash}#${u.input.outputIndex}`, address: u.output.address };
          },
          fetchAt: async (at) =>
            new Map(
              (await chain.provider.fetchAddressUTxOs(at)).map((u) => [
                `${u.input.txHash}#${u.input.outputIndex}`,
                cst.toTxUnspentOutput(u).toCbor(),
              ]),
            ),
        });
        const connected = { id, name: source.name ?? id, icon: source.icon, api, address, keyHash };
        setWallet(connected);
        remember(id);
        await readBalance(connected).catch((e) => setError(`${BALANCE_ERROR}${errorMessage(e)}`));
      } catch (e) {
        setWallet(null);
        setBalance(null);
        setError(errorMessage(e));
      } finally {
        setConnecting(false);
      }
    },
    [readBalance],
  );

  // Reconnect to the wallet used last time, if it still allows this site.
  // Extensions inject window.cardano a little after load, so look for a few
  // seconds before giving up.
  useEffect(() => {
    const id = remembered();
    if (id === null) return;
    let stopped = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = async () => {
      if (stopped) return;
      const source = injected()[id];
      if (source === undefined) {
        tries += 1;
        if (tries < 20) timer = setTimeout(attempt, 250);
        return;
      }
      if (source.isEnabled && (await source.isEnabled().catch(() => false)) && !stopped) await connect(id);
    };
    timer = setTimeout(attempt, 250);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [connect]);

  const disconnect = useCallback(() => {
    setWallet(null);
    setBalance(null);
    setError(null);
    remember(null);
  }, []);

  const refreshBalance = useCallback(async () => {
    if (wallet) await readBalance(wallet).catch((e) => setError(`${BALANCE_ERROR}${errorMessage(e)}`));
  }, [wallet, readBalance]);

  const value = useMemo(
    () => ({ available, wallet, balance, connecting, error, connect, disconnect, refreshBalance }),
    [available, wallet, balance, connecting, error, connect, disconnect, refreshBalance],
  );
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletContextValue {
  const value = useContext(WalletContext);
  if (value === null) throw new Error("useWallet must be used inside <WalletProvider>");
  return value;
}
