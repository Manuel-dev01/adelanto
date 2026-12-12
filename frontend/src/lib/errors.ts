// Error messages as users see them. Mesh errors (TxBuildError, TxPlanError,
// provider errors) are kept with their code for the Details; CIP-30 wallets
// reject with plain objects `{ code, info }`. `plainError` turns the ones
// people meet most (a provider that did not answer, a declined prompt) into a
// sentence, with the raw text kept for a "Details" disclosure.

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const prefix = typeof code === "string" ? `${code}: ` : "";
    const cause = (error as { cause?: unknown }).cause;
    const causeText = cause !== undefined && cause !== error ? describe(cause) : "";
    return `${prefix}${error.message}${causeText && !error.message.includes(causeText) ? ` (${causeText})` : ""}`;
  }
  return describe(error);
}

function describe(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    const { info, message, code, error, status, data } = value as Record<string, unknown>;
    const text = info ?? message ?? error;
    if (typeof text === "string") return typeof code === "number" ? `Wallet error ${code}: ${text}` : text;
    // A Mesh provider error: { data, headers, status }.
    if (typeof status === "number") {
      const inner = typeof data === "object" && data !== null ? (data as Record<string, unknown>).error : data;
      return `The chain provider answered ${status}${typeof inner === "string" ? `: ${inner}` : ""}`;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Did the user decline a wallet prompt? */
export function isDeclined(message: string): boolean {
  return /(user|wallet).*(declin|reject|cancel|refus)|(declin|reject|cancel)ed by|declined to sign|sign_declined|code -?[23]\b/i.test(
    message,
  );
}

/** Does the message say the chain provider (or the network to it) failed, rather than the request? */
export function providerFailure(message: string): { status: number | null } | null {
  const status = /(?:answered|"status"\s*:)\s*(5\d\d|429)\b/i.exec(message);
  if (status) return { status: Number(status[1]) };
  if (/provider unreachable|failed to fetch|fetch failed|network ?error|timed? ?out|econnre|socket hang up/i.test(message)) {
    return { status: null };
  }
  return null;
}

/**
 * An error as a sentence to show, and the raw text for Details (null when the
 * sentence is the raw text). A leading plain-words context such as "Could not
 * read the protocol settings: " is kept.
 */
export function plainError(message: string): { text: string; detail: string | null } {
  const split = /^([A-Z][^:{}"]{0,80}): ([\s\S]+)$/.exec(message);
  // Context is words ("Could not read …"), not a code or type ("SIGN_DECLINED", "TypeError").
  const context = split && /\s/.test(split[1]!) && !providerFailure(split[1]!) ? split[1]! : null;
  const raw = context ? split![2]! : message;
  let text: string | null = null;
  const failure = providerFailure(raw);
  if (failure) {
    text =
      failure.status === 429
        ? "The chain provider is busy (429). Try again in a moment."
        : `The chain provider didn't answer${failure.status ? ` (${failure.status})` : ""}. Try again in a moment.`;
  } else if (isDeclined(raw) && !/^You declined/.test(raw)) {
    text = "You declined in your wallet, so nothing was sent.";
  }
  if (text === null) return { text: message, detail: null };
  return { text: context ? `${context}: ${text}` : text, detail: message };
}
