import { describe, expect, it } from "vitest";

import { bodyHash, canonicalJson, parseRequestMessage, requestMessage, signRequest, utf8Hex } from "./signed-request.js";

describe("signed requests", () => {
  it("writes the same JSON whatever the key order", () => {
    expect(canonicalJson({ b: 1, a: [{ d: null, c: "x" }] })).toBe('{"a":[{"c":"x","d":null}],"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it("hashes the body as the server parses it", async () => {
    const sent = { action: "offer", debt: "102", note: undefined };
    expect(await bodyHash(sent)).toBe(await bodyHash(JSON.parse(JSON.stringify(sent))));
    expect(await bodyHash(sent)).toMatch(/^[0-9a-f]{64}$/);
    expect(await bodyHash({ debt: "103" })).not.toBe(await bodyHash({ debt: "102" }));
  });

  it("reads back the message it writes, and nothing else", () => {
    const fields = { action: "cancel", target: "/api/advances/x", body: "ab", issued: "2026-01-01T00:00:00.000Z", nonce: "cd" };
    expect(parseRequestMessage(requestMessage(fields))).toEqual(fields);
    expect(parseRequestMessage("hello")).toBeNull();
    expect(parseRequestMessage(requestMessage(fields).replace("action:", "verb:"))).toBeNull();
    expect(parseRequestMessage(`${requestMessage(fields)}\nextra: 1`)).toBeNull();
  });

  it("asks the signer to sign the message's UTF-8 bytes", async () => {
    let signed = "";
    const auth = await signRequest(
      async (payload) => {
        signed = payload;
        return { key: "aa", signature: "bb" };
      },
      "addr_test1xyz",
      { action: "withdraw", target: "/api/advances/1", body: { action: "withdraw" } },
      Date.UTC(2026, 0, 1),
    );
    expect(signed).toBe(utf8Hex(auth.message));
    const fields = parseRequestMessage(auth.message)!;
    expect(fields.issued).toBe("2026-01-01T00:00:00.000Z");
    expect(fields.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(fields.body).toBe(await bodyHash({ action: "withdraw" }));
    expect(auth).toMatchObject({ address: "addr_test1xyz", key: "aa", signature: "bb" });
  });
});
