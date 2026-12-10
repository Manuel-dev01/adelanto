import { NextResponse } from "next/server";

import { ConfigError } from "./config";
import { RequestError } from "./store";

// Helpers of the JSON API routes.

export const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** The request body as JSON, refusing bodies over `limit` bytes. */
export async function readJson(request: Request, limit = 16_000): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) throw new RequestError("Request body is too large", 413);
  const text = await request.text();
  if (text.length > limit) throw new RequestError("Request body is too large", 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new RequestError("Request body must be JSON");
  }
}

/** Run a handler, answering known errors with their message and status. */
export async function handle(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    if (error instanceof ConfigError) return json({ error: error.message }, 500);
    console.error(error);
    return json({ error: "Internal error; see the server log" }, 500);
  }
}
