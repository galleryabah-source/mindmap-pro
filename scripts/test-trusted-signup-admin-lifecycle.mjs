import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  throw new Error("Local Supabase URL, publishable key, and service-role test key are required.");
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
const publicClient = createClient(supabaseUrl, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const email = `trusted-signup-${suffix}@example.test`;
const password = `Local-Test-${suffix}-Aa1!`;
let userId;

try {
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: false,
    app_metadata: { app_context: "mindmap-pro" },
    user_metadata: { display_name: "MindMap local integration" },
  });

  if (created.error || !created.data.user) {
    throw new Error(`Admin createUser failed: ${created.error?.message ?? "missing user"}`);
  }

  userId = created.data.user.id;
  if (created.data.user.app_metadata?.app_context !== "mindmap-pro") {
    throw new Error("Admin createUser did not persist trusted app_metadata.");
  }
  if (created.data.user.email_confirmed_at) {
    throw new Error("Admin createUser unexpectedly auto-confirmed the email.");
  }

  const generated = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });

  if (generated.error || !generated.data?.properties?.hashed_token) {
    throw new Error(`Admin generateLink(magiclink) failed: ${generated.error?.message ?? "missing hashed token"}`);
  }

  const verified = await publicClient.auth.verifyOtp({
    token_hash: generated.data.properties.hashed_token,
    type: "email",
  });

  if (verified.error || verified.data.user?.id !== userId || !verified.data.session) {
    throw new Error(`Email token verification failed: ${verified.error?.message ?? "wrong user or missing session"}`);
  }

  const afterVerification = await admin.auth.admin.getUserById(userId);
  if (afterVerification.error || !afterVerification.data.user?.email_confirmed_at) {
    throw new Error("Email verification did not confirm the Admin-created identity.");
  }
  if (afterVerification.data.user.app_metadata?.app_context !== "mindmap-pro") {
    throw new Error("Trusted app_metadata was not preserved after email verification.");
  }

  const passwordSignIn = await publicClient.auth.signInWithPassword({ email, password });
  if (passwordSignIn.error || passwordSignIn.data.user?.id !== userId) {
    throw new Error("Password sign-in failed after email confirmation.");
  }

  console.log("PASS: Admin createUser assigned trusted app_metadata without auto-confirming email.");
  console.log("PASS: Admin generateLink(magiclink) generated a one-time confirmation token for that existing user.");
  console.log("PASS: verifyOtp(type=email) confirmed the same identity and preserved trusted app_metadata.");
  console.log("PASS: the confirmed user can authenticate with the original password.");
} finally {
  if (userId) {
    await admin.auth.admin.deleteUser(userId);
  }
}
