// Error messages as users see them. Mesh errors (TxBuildError, TxPlanError,
// provider errors) are shown verbatim, with their code; CIP-30 wallets reject
// with plain objects `{ code, info }`.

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
    const { info, message, code, error } = value as Record<string, unknown>;
    const text = info ?? message ?? error;
    if (typeof text === "string") return typeof code === "number" ? `Wallet error ${code}: ${text}` : text;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}
