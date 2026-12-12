import { afterEach, describe, expect, it, vi } from "vitest";

import { errorMessage, isDeclined, plainError, providerFailure } from "./errors";
import { withRetry } from "./hooks";

describe("errorMessage", () => {
  it("reads a Mesh provider error as a status, not raw JSON", () => {
    const meshError = { data: { error: "Bad Gateway" }, headers: {}, status: 502 };
    expect(errorMessage(meshError)).toBe("The chain provider answered 502: Bad Gateway");
    expect(errorMessage(new Error("Could not read", { cause: meshError }))).toBe(
      "Could not read (The chain provider answered 502: Bad Gateway)",
    );
  });

  it("keeps a CIP-30 wallet code", () => {
    expect(errorMessage({ code: 2, info: "user declined to sign" })).toBe("Wallet error 2: user declined to sign");
  });
});

describe("plainError", () => {
  it("turns a provider failure into a sentence, keeping the context and the raw text", () => {
    const raw = 'Could not read the protocol settings: {"data":{"error":"Bad Gateway"},"status":502}';
    expect(plainError(raw)).toEqual({
      text: "Could not read the protocol settings: The chain provider didn't answer (502). Try again in a moment.",
      detail: raw,
    });
    expect(plainError("The chain provider answered 429: Too Many Requests").text).toBe(
      "The chain provider is busy (429). Try again in a moment.",
    );
    expect(plainError("TypeError: Failed to fetch").text).toBe("The chain provider didn't answer. Try again in a moment.");
  });

  it("words a declined wallet prompt plainly", () => {
    expect(plainError("SIGN_DECLINED: user declined sign tx")).toEqual({
      text: "You declined in your wallet, so nothing was sent.",
      detail: "SIGN_DECLINED: user declined sign tx",
    });
    // Already plain: left alone.
    const plain = "You declined to sign the message, so nothing was changed.";
    expect(plainError(plain)).toEqual({ text: plain, detail: null });
  });

  it("leaves other messages as they are", () => {
    expect(plainError("Enter an amount above zero.")).toEqual({ text: "Enter an amount above zero.", detail: null });
    // A 4xx from the provider is about the request, not an outage.
    expect(providerFailure("The chain provider answered 400: bad tx")).toBeNull();
    expect(providerFailure('{"status": 503}')).toEqual({ status: 503 });
  });

  it("recognises declines from several wallets", () => {
    expect(isDeclined("Wallet error 2: user declined to sign")).toBe(true);
    expect(isDeclined("SIGN_DECLINED")).toBe(true);
    expect(isDeclined("User rejected the request")).toBe(true);
    expect(isDeclined("UTxO Balance Insufficient")).toBe(false);
  });
});

describe("withRetry", () => {
  afterEach(() => vi.useRealTimers());

  it("tries again after each delay and returns the first success", async () => {
    vi.useFakeTimers();
    const action = vi.fn().mockRejectedValueOnce(new Error("502")).mockRejectedValueOnce(new Error("502")).mockResolvedValue(7);
    const result = withRetry(action, [1_000, 3_000]);
    await vi.advanceTimersByTimeAsync(999);
    expect(action).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(action).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(result).resolves.toBe(7);
    expect(action).toHaveBeenCalledTimes(3);
  });

  it("throws the last error once the delays run out", async () => {
    vi.useFakeTimers();
    const action = vi.fn().mockRejectedValue(new Error("still down"));
    const result = withRetry(action, [10]);
    const settled = expect(result).rejects.toThrow("still down");
    await vi.advanceTimersByTimeAsync(10);
    await settled;
    expect(action).toHaveBeenCalledTimes(2);
  });
});
