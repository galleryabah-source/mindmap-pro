export type SignupInput = {
  email: string;
  password: string;
};

export type SignupInputResult =
  | { ok: true; value: SignupInput }
  | { ok: false; code: "INVALID_SIGNUP_INPUT" };

const EMAIL_MAX_LENGTH = 254;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;
const ALLOWED_KEYS = new Set(["email", "password"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse the deliberately small public signup contract.
 *
 * Application context, role, workspace, tenant and redirect are not accepted
 * from the browser. The server must assign trusted app_metadata itself.
 */
export function parseSignupInput(value: unknown): SignupInputResult {
  if (!isRecord(value)) {
    return { ok: false, code: "INVALID_SIGNUP_INPUT" };
  }

  if (Object.keys(value).some((key) => !ALLOWED_KEYS.has(key))) {
    return { ok: false, code: "INVALID_SIGNUP_INPUT" };
  }

  if (typeof value.email !== "string" || typeof value.password !== "string") {
    return { ok: false, code: "INVALID_SIGNUP_INPUT" };
  }

  const email = value.email.trim();
  const password = value.password;

  if (
    email.length < 3 ||
    email.length > EMAIL_MAX_LENGTH ||
    /[\s\u0000-\u001f\u007f]/.test(email) ||
    !/^[^@]+@[^@]+\.[^@]+$/.test(email) ||
    password.length < PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH ||
    password.includes("\u0000")
  ) {
    return { ok: false, code: "INVALID_SIGNUP_INPUT" };
  }

  return { ok: true, value: { email, password } };
}
