"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { formatAda, formatAmount, shorten } from "@/lib/format";
import { useChain } from "@/lib/hooks";
import { useWallet } from "@/lib/wallet";

import { ArrowsClockwise, ArrowUpRight, Buildings, Copy, HandCoins, SignOut, UserCircle, Vault, Warning } from "./icons";
import { ThemeToggle } from "./theme";

const ROLES = [
  { href: "/worker", label: "Worker", Icon: UserCircle },
  { href: "/employer", label: "Employer", Icon: Buildings },
  { href: "/lender", label: "Lender", Icon: HandCoins },
  { href: "/treasury", label: "Treasury", Icon: Vault },
];

const NETWORK_NAMES = { preprod: "Preprod", preview: "Preview", mainnet: "Mainnet" } as const;

export function Header() {
  const pathname = usePathname();
  const { chain } = useChain();
  const { error } = useWallet();
  const network = chain?.config.network;

  return (
    <>
      <header className="app-header">
        <Link href="/" className="brand">
          adelanto
        </Link>
        <nav className="role-nav" aria-label="Role">
          {ROLES.map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              className="role-link"
              title={label}
              aria-current={pathname === href ? "page" : undefined}
            >
              <Icon size={16} aria-hidden="true" />
              {/* Icon only on narrow desktops; the label stays for screen readers. */}
              <span className="role-label">{label}</span>
            </Link>
          ))}
        </nav>
        <span className="spacer" />
        {network && (
          <span
            className={network === "mainnet" ? "net-badge net-main" : "net-badge"}
            title={network === "mainnet" ? NETWORK_NAMES[network] : `${NETWORK_NAMES[network]} · test network`}
          >
            <span className="net-dot" aria-hidden="true" />
            {/* Only the dot on the narrowest phones; the name stays for screen readers. */}
            <span className="net-name">{NETWORK_NAMES[network]}</span>
            {network !== "mainnet" && <span className="net-extra"> · test network</span>}
          </span>
        )}
        <ThemeToggle />
        <WalletChip explorer={chain?.config.explorer ?? null} />
      </header>
      {error && (
        <div className="banner banner-bad" role="alert">
          <Warning size={18} weight="fill" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
    </>
  );
}

/** The role switcher at the bottom of the screen on phones. */
export function BottomNav() {
  const pathname = usePathname();
  return (
    <nav className="bottom-nav" aria-label="Role">
      {ROLES.map(({ href, label, Icon }) => (
        <Link key={href} href={href} className="bottom-link" aria-current={pathname === href ? "page" : undefined}>
          <Icon size={22} aria-hidden="true" />
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** A popup menu: opens on click, arrow keys move, Escape or a click outside closes. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const items = () => Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!open) return;
    // Never scroll the page to the menu: on a narrow screen that leaves it stuck sideways.
    items()[0]?.focus({ preventScroll: true });
    function onDown(event: MouseEvent) {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (!open) return;
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      list[(index + step + list.length) % list.length]?.focus({ preventScroll: true });
    } else if (event.key === "Home") {
      event.preventDefault();
      list[0]?.focus({ preventScroll: true });
    } else if (event.key === "End") {
      event.preventDefault();
      list[list.length - 1]?.focus({ preventScroll: true });
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  return { open, setOpen, root, trigger, close, onKeyDown };
}

function MenuItem({ onSelect, children, tone }: { onSelect: () => void; children: ReactNode; tone?: "bad" }) {
  return (
    <button type="button" role="menuitem" tabIndex={-1} className={tone ? `menu-item menu-item-${tone}` : "menu-item"} onClick={onSelect}>
      {children}
    </button>
  );
}

function WalletChip({ explorer }: { explorer: string | null }) {
  const { available, wallet, balance, connecting, connect, disconnect, refreshBalance } = useWallet();
  const menu = useMenu();

  if (wallet) {
    return (
      <div className="menu-root" ref={menu.root} onKeyDown={menu.onKeyDown}>
        <button
          type="button"
          ref={menu.trigger}
          className="wallet-chip"
          aria-haspopup="menu"
          aria-expanded={menu.open}
          onClick={() => menu.setOpen((o) => !o)}
        >
          <span className="wallet-avatar" aria-hidden="true">
            {wallet.icon && <img src={wallet.icon} alt="" width={18} height={18} />}
          </span>
          <span className="wallet-text">
            <span className="wallet-address">{shorten(wallet.address, 9, 4)}</span>
            <span className="wallet-balance">
              {balance ? `${formatAmount(balance.tusd)} tUSD · ${formatAda(balance.lovelace)} tADA` : "Reading balance…"}
            </span>
          </span>
        </button>
        {menu.open && (
          <div className="menu" role="menu" aria-label="Wallet">
            <div className="menu-info">
              <span className="muted small">Wallet · {wallet.name}</span>
              <code className="mono break">{wallet.address}</code>
            </div>
            <div className="menu-balances">
              <span>tUSD</span>
              <strong className="num">{balance ? formatAmount(balance.tusd) : "…"}</strong>
              <span>tADA</span>
              <strong className="num">{balance ? formatAda(balance.lovelace) : "…"}</strong>
            </div>
            <MenuItem onSelect={() => void refreshBalance()}>
              <ArrowsClockwise size={16} aria-hidden="true" /> Refresh balance
            </MenuItem>
            <MenuItem
              onSelect={() => {
                void navigator.clipboard?.writeText(wallet.address).catch(() => undefined);
                menu.close();
              }}
            >
              <Copy size={16} aria-hidden="true" /> Copy address
            </MenuItem>
            {explorer && (
              <MenuItem
                onSelect={() => {
                  window.open(`${explorer}/address/${wallet.address}`, "_blank", "noreferrer");
                  menu.close(false);
                }}
              >
                <ArrowUpRight size={16} aria-hidden="true" /> View on explorer
              </MenuItem>
            )}
            <MenuItem
              tone="bad"
              onSelect={() => {
                menu.close(false);
                disconnect();
              }}
            >
              <SignOut size={16} aria-hidden="true" /> Disconnect
            </MenuItem>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="menu-root" ref={menu.root} onKeyDown={menu.onKeyDown}>
      <button
        type="button"
        ref={menu.trigger}
        className="btn btn-primary"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={() => menu.setOpen((o) => !o)}
        disabled={connecting}
      >
        {connecting ? (
          "Connecting…"
        ) : (
          <>
            Connect<span className="connect-extra"> wallet</span>
          </>
        )}
      </button>
      {menu.open &&
        (available.length === 0 ? (
          <div className="menu">
            <p className="menu-info muted">
              No Cardano wallet found in this browser. Install Lace, Eternl or another CIP-30 wallet, set it to the test
              network, and reload.
            </p>
          </div>
        ) : (
          <div className="menu" role="menu" aria-label="Choose a wallet">
            {available.map((w) => (
              <MenuItem
                key={w.id}
                onSelect={() => {
                  menu.close(false);
                  void connect(w.id);
                }}
              >
                {w.icon && <img src={w.icon} alt="" width={20} height={20} />} {w.name}
              </MenuItem>
            ))}
          </div>
        ))}
    </div>
  );
}
