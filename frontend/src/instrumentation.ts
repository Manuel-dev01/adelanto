// Runs once when the server starts. Node tries a host's IPv6 and IPv4
// addresses in turn, 250 ms each; where IPv6 is unreachable (WSL) and the
// provider takes longer to accept, every attempt fails with ETIMEDOUT and
// /api/provider answers 502. Each attempt gets two seconds instead.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const net = await import("node:net");
    net.setDefaultAutoSelectFamilyAttemptTimeout(2_000);
  }
}
