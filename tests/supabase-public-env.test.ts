import { afterEach, describe, expect, it, vi } from "vitest";
import { getSupabasePublicEnv } from "../lib/supabase/env";

describe("Supabase public authentication configuration", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("fails closed when the dedicated project URL or publishable key is absent", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    expect(() => getSupabasePublicEnv()).toThrow(/shared Gallery Abah Supabase project/i);
  });

  it("accepts a valid HTTPS project URL and publishable key", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mindmap-project.supabase.co/");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    expect(getSupabasePublicEnv()).toEqual({
      url: "https://mindmap-project.supabase.co",
      publishableKey: "sb_publishable_test",
    });
  });

  it("rejects invalid URLs and non-HTTPS remote endpoints", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "not-a-url");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    expect(() => getSupabasePublicEnv()).toThrow(/valid absolute URL/i);

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://db.example.com");
    expect(() => getSupabasePublicEnv()).toThrow(/must use HTTPS/i);
  });

  it("allows HTTP only for loopback development endpoints", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    expect(getSupabasePublicEnv().url).toBe("http://127.0.0.1:54321");
  });
});
