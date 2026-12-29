import { describe, expect, it } from "vitest";
import { parseSignupInput } from "@/lib/server/signup-input";

describe("parseSignupInput", () => {
  it("accepts the minimal email and password contract", () => {
    expect(parseSignupInput({
      email: "  person@example.com  ",
      password: "correct-horse-battery",
    })).toEqual({
      ok: true,
      value: {
        email: "person@example.com",
        password: "correct-horse-battery",
      },
    });
  });

  it("does not trim or otherwise mutate passwords", () => {
    expect(parseSignupInput({
      email: "person@example.com",
      password: " password ",
    })).toEqual({
      ok: true,
      value: {
        email: "person@example.com",
        password: " password ",
      },
    });
  });

  it.each([
    null,
    undefined,
    [],
    "person@example.com",
    {},
    { email: "person@example.com" },
    { password: "correct-horse-battery" },
    { email: 42, password: "correct-horse-battery" },
    { email: "person@example.com", password: 42 },
    { email: "not-an-email", password: "correct-horse-battery" },
    { email: "person@example.com", password: "short" },
    { email: "person@example.com", password: "x".repeat(129) },
    { email: "person@example.com", password: "contains\u0000null" },
  ])("rejects malformed signup payloads", (input) => {
    expect(parseSignupInput(input)).toEqual({
      ok: false,
      code: "INVALID_SIGNUP_INPUT",
    });
  });

  it.each([
    { email: "person@example.com", password: "correct-horse-battery", app_context: "mindmap-pro" },
    { email: "person@example.com", password: "correct-horse-battery", role: "owner" },
    { email: "person@example.com", password: "correct-horse-battery", workspace_id: "arbitrary" },
    { email: "person@example.com", password: "correct-horse-battery", tenant_id: "arbitrary" },
    { email: "person@example.com", password: "correct-horse-battery", redirectTo: "https://attacker.example" },
  ])("rejects client-supplied trust-boundary fields", (input) => {
    expect(parseSignupInput(input)).toEqual({
      ok: false,
      code: "INVALID_SIGNUP_INPUT",
    });
  });

  it("rejects oversized email addresses", () => {
    expect(parseSignupInput({
      email: `${"a".repeat(245)}@example.com`,
      password: "correct-horse-battery",
    })).toEqual({
      ok: false,
      code: "INVALID_SIGNUP_INPUT",
    });
  });
});
