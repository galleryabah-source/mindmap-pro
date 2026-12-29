import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  verifyOtp: vi.fn(),
  exchangeCodeForSession: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

import { GET } from "@/app/auth/callback/route";

describe("GET /auth/callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createClient.mockResolvedValue({
      auth: {
        verifyOtp: mocks.verifyOtp,
        exchangeCodeForSession: mocks.exchangeCodeForSession,
      },
    });
    mocks.verifyOtp.mockResolvedValue({ error: null });
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null });
  });

  it("verifies only the documented email token-hash type and removes the token from redirect", async () => {
    const request = new NextRequest(
      "https://mindmap.example/auth/callback?token_hash=one-time-secret&type=email",
    );

    const response = await GET(request);
    const locationHeader = response.headers.get("location");
    expect(locationHeader).not.toBeNull();
    const location = new URL(locationHeader ?? "");

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: "one-time-secret",
      type: "email",
    });
    expect(location.pathname).toBe("/dashboard");
    expect(location.search).toBe("");
    expect(location.toString()).not.toContain("one-time-secret");
  });

  it("rejects unsupported token types without calling Supabase", async () => {
    const request = new NextRequest(
      "https://mindmap.example/auth/callback?token_hash=secret&type=recovery",
    );

    const response = await GET(request);
    const locationHeader = response.headers.get("location");
    expect(locationHeader).not.toBeNull();
    const location = new URL(locationHeader ?? "");

    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe("auth_callback");
    expect(location.toString()).not.toContain("secret");
  });

  it("preserves the existing PKCE code exchange", async () => {
    const request = new NextRequest(
      "https://mindmap.example/auth/callback?code=pkce-code",
    );

    const response = await GET(request);
    const locationHeader = response.headers.get("location");
    expect(locationHeader).not.toBeNull();
    const location = new URL(locationHeader ?? "");

    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith("pkce-code");
    expect(location.pathname).toBe("/dashboard");
    expect(location.search).toBe("");
  });

  it("redirects failed token verification to the local login page", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: new Error("expired") });
    const request = new NextRequest(
      "https://mindmap.example/auth/callback?token_hash=expired-token&type=email",
    );

    const response = await GET(request);
    const locationHeader = response.headers.get("location");
    expect(locationHeader).not.toBeNull();
    const location = new URL(locationHeader ?? "");

    expect(location.origin).toBe("https://mindmap.example");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe("auth_callback");
    expect(location.toString()).not.toContain("expired-token");
  });
});
