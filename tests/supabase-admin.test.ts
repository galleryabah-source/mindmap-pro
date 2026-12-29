import { beforeEach, describe, expect, it, vi } from "vitest";

const { createSupabaseClient } = vi.hoisted(() => ({
  createSupabaseClient: vi.fn(() => ({ auth: { admin: {} } })),
}));

vi.mock("server-only", () => ({}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: createSupabaseClient,
}));

import { createAdminClient } from "@/lib/supabase/admin";

describe("createAdminClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-publishable-key";
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  it("fails closed when the server-only service role key is missing", () => {
    expect(() => createAdminClient()).toThrow(
      "Supabase server administration is not configured.",
    );
    expect(createSupabaseClient).not.toHaveBeenCalled();
  });

  it("creates a non-persistent server admin client with the private key", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-server-only-secret";

    const client = createAdminClient();

    expect(client).toBeDefined();
    expect(createSupabaseClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "test-server-only-secret",
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
        },
        db: { schema: "mindmap" },
      },
    );
  });
});
