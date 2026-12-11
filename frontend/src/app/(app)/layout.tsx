import type { ReactNode } from "react";

import { BottomNav, Header } from "@/components/header";

// The app pages (worker, employer, lender, treasury) share the app header and,
// on phones, the role bar at the bottom of the screen.

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header />
      <main id="main" className="app-main">
        {children}
      </main>
      <footer className="app-footer">
        Adelanto runs on a Cardano test network with a test dollar token (tUSD). Nothing here has real value.
      </footer>
      <BottomNav />
    </div>
  );
}
