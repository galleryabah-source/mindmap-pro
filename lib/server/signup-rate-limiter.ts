import "server-only";

import { createHmac } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

type SignupRateLimitRpcResult = {
  allowed: boolean;
  retry_after_seconds: number;
};

function getHmacSecret(): string {
  const secret = process.env.SIGNUP_RATE_LIMIT_HMAC_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("Signup rate limiting is not configured.");
  }
  return secret;
}

export function hashSignupRateLimitKey(
  secret: string,
  namespace: "email" | "network" | "global",
  value: string,
): string {
  if (Buffer.byteLength(secret, "utf8") < 32 || !value.trim()) {
    throw new Error("Signup rate limiting is not configured.");
  }

  return createHmac("sha256", secret)
    .update(namespace)
    .update("\0")
    .update(value.trim().toLowerCase())
    .digest("hex");
}

/**
 * Uses the shared Postgres limiter. clientFingerprint must come from a
 * deployment-configured trusted proxy adapter, never an arbitrary browser
 * header. A missing/invalid configuration fails closed.
 */
export async function reserveSignupAttempt(input: {
  normalizedEmail: string;
  clientFingerprint: string;
}): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const secret = getHmacSecret();
  const emailHash = hashSignupRateLimitKey(secret, "email", input.normalizedEmail);
  const networkHash = hashSignupRateLimitKey(secret, "network", input.clientFingerprint);
  const globalHash = hashSignupRateLimitKey(secret, "global", "mindmap-pro-signup");

  const { data, error } = await createAdminClient().rpc("reserve_signup_rate_limit", {
    p_email_hash: emailHash,
    p_network_hash: networkHash,
    p_global_hash: globalHash,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Signup rate limiting is temporarily unavailable.");
  }

  const result = data as unknown as SignupRateLimitRpcResult;
  if (
    typeof result.allowed !== "boolean" ||
    !Number.isInteger(result.retry_after_seconds) ||
    result.retry_after_seconds < 0
  ) {
    throw new Error("Signup rate limiting returned an invalid response.");
  }

  return result.allowed
    ? { allowed: true }
    : { allowed: false, retryAfterSeconds: result.retry_after_seconds };
}
