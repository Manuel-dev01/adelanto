import { ConfigError, upstream } from "@/lib/server/config";
import { checkProviderPath } from "@/lib/validate";

// The chain provider, proxied: the browser's Mesh provider (Koios or
// Blockfrost) uses this route as its base URL, and the key is added here, so
// it never reaches the browser. Only GET and POST, a checked path, and the
// headers the providers need are forwarded.

export const dynamic = "force-dynamic";

const MAX_BODY = 512_000;
const FORWARDED_REQUEST_HEADERS = ["content-type", "accept"];
const FORWARDED_RESPONSE_HEADERS = ["content-type"];

type Context = { params: Promise<{ path: string[] }> };

async function forward(request: Request, context: Context): Promise<Response> {
  const { path } = await context.params;
  const route = checkProviderPath(path);
  if (route === null) return Response.json({ error: "Invalid provider path" }, { status: 400 });

  let target: { baseUrl: string; headers: Record<string, string> };
  try {
    target = upstream();
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : "Provider not configured";
    return Response.json({ error: message }, { status: 500 });
  }

  const headers = new Headers(target.headers);
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  let body: ArrayBuffer | undefined;
  if (request.method === "POST") {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY) {
      return Response.json({ error: "Request body is too large" }, { status: 413 });
    }
  }

  const search = new URL(request.url).search;
  let response: Response;
  try {
    response = await fetch(`${target.baseUrl}/${route}${search}`, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    return Response.json(
      { error: `Provider unreachable: ${(error as Error).message}` },
      { status: 502 },
    );
  }

  const out = new Headers({ "Cache-Control": "no-store" });
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(await response.arrayBuffer(), { status: response.status, headers: out });
}

export const GET = forward;
export const POST = forward;
