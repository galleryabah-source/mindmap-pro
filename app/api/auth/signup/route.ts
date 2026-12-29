import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createTrustedSignupDependencies } from "@/lib/server/signup-adapters";
import { getCloudflareTrustedClientFingerprint } from "@/lib/server/cloudflare-trusted-proxy";
import { parseSignupInput } from "@/lib/server/signup-input";
import { runTrustedSignup } from "@/lib/server/signup-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;

function json(body: Record<string, unknown>, status: number, headers?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
      ...headers,
    },
  });
}


async function readBoundedBody(request: Request): Promise<string> {
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new RangeError("SIGNUP_BODY_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(body);
}

function isAllowedOrigin(request: NextRequest): boolean {
  const configuredOrigin = process.env.MINDMAP_PUBLIC_APP_ORIGIN?.trim();
  if (!configuredOrigin) return false;

  try {
    const expected = new URL(configuredOrigin);
    const supplied = request.headers.get("origin");
    if (!supplied) return false;
    const actual = new URL(supplied);
    return (
      actual.origin === expected.origin &&
      expected.pathname === "/" &&
      expected.search === "" &&
      expected.hash === ""
    );
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  // The endpoint exists in code but remains inert until an operator explicitly
  // enables it after origin restriction, secrets, provider and staging gates.
  if (process.env.MINDMAP_SIGNUP_ENABLED !== "true") {
    return json({ error: "SIGNUP_UNAVAILABLE" }, 404);
  }

  if (!isAllowedOrigin(request)) {
    return json({ error: "REQUEST_REJECTED" }, 403);
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return json({ error: "INVALID_REQUEST" }, 415);
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return json({ error: "REQUEST_TOO_LARGE" }, 413);
  }

  let clientFingerprint: string;
  try {
    clientFingerprint = await getCloudflareTrustedClientFingerprint(request);
  } catch {
    return json({ error: "REQUEST_REJECTED" }, 403);
  }


  let rawBody: string;
  try {
    rawBody = await readBoundedBody(request);
  } catch (error) {
    if (error instanceof RangeError && error.message === "SIGNUP_BODY_TOO_LARGE") {
      return json({ error: "REQUEST_TOO_LARGE" }, 413);
    }
    return json({ error: "INVALID_REQUEST" }, 400);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "INVALID_SIGNUP_INPUT" }, 400);
  }

  const parsed = parseSignupInput(payload);
  if (!parsed.ok) {
    return json({ error: "INVALID_SIGNUP_INPUT" }, 400);
  }

  try {
    const result = await runTrustedSignup(
      parsed.value,
      { requestId: randomUUID(), clientFingerprint },
      createTrustedSignupDependencies(clientFingerprint),
    );

    if (result.kind === "rate_limited") {
      return json(
        { error: "TRY_AGAIN_LATER" },
        429,
        { "Retry-After": String(result.retryAfterSeconds) },
      );
    }

    // Deliberately identical for new, duplicate, and already-active addresses.
    return json({ status: "accepted" }, 202);
  } catch {
    // Do not disclose Auth, database, provider or account-existence details.
    return json({ error: "SIGNUP_TEMPORARILY_UNAVAILABLE" }, 503);
  }
}
