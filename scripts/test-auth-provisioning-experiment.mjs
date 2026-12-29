import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  throw new Error("Disposable local Supabase credentials are required.");
}

const suffix = `auth-provisioning-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const publicClient = createClient(supabaseUrl, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const createdUserIds = [];

function report(label, value) {
  console.log(`${label}: ${JSON.stringify(value)}`);
}

try {
  // Public signup experiment: the app marker is deliberately user metadata,
  // because this is the same trust boundary used by the browser form.
  const publicEmail = `${suffix}-public@example.test`;
  const publicSignup = await publicClient.auth.signUp({
    email: publicEmail,
    password: `Local-Test-${suffix}-Aa1!`,
    options: {
      data: { app_context: "mindmap-pro", experiment: suffix },
      emailRedirectTo: "http://localhost:3000/auth/callback",
    },
  });
  if (publicSignup.error) {
    throw new Error(`Public signUp experiment failed: ${publicSignup.error.message}`);
  }
  if (publicSignup.data.user?.id) createdUserIds.push(publicSignup.data.user.id);
  const publicUser = publicSignup.data.user
    ? await admin.auth.admin.getUserById(publicSignup.data.user.id)
    : null;
  report("PUBLIC_SIGNUP", {
    userCreated: Boolean(publicSignup.data.user),
    sessionIssuedBeforeConfirmation: Boolean(publicSignup.data.session),
    emailConfirmed: Boolean(publicUser?.data.user?.email_confirmed_at),
    userMetadataContainsAppContext: publicUser?.data.user?.user_metadata?.app_context === "mindmap-pro",
  });

  // Admin createUser experiment: record whether trusted app_metadata is
  // persisted at creation. Do not auto-confirm this test identity.
  const adminEmail = `${suffix}-admin@example.test`;
  const adminCreated = await admin.auth.admin.createUser({
    email: adminEmail,
    password: `Local-Test-${suffix}-Bb2!`,
    email_confirm: false,
    app_metadata: { app_context: "mindmap-pro", provisioned_by: "server-experiment" },
    user_metadata: { experiment: suffix },
  });
  if (adminCreated.error || !adminCreated.data.user) {
    throw new Error(`Admin createUser experiment failed: ${adminCreated.error?.message ?? "missing user"}`);
  }
  createdUserIds.push(adminCreated.data.user.id);
  const adminUser = await admin.auth.admin.getUserById(adminCreated.data.user.id);
  if (adminUser.error || !adminUser.data.user) {
    throw new Error(`Admin getUserById failed: ${adminUser.error?.message ?? "missing user"}`);
  }
  report("ADMIN_CREATE_USER", {
    userCreated: true,
    emailConfirmed: Boolean(adminUser.data.user.email_confirmed_at),
    trustedAppMetadataPersisted: adminUser.data.user.app_metadata?.app_context === "mindmap-pro",
  });

  // This is intentionally observational. The supported behavior for an
  // already-created, unconfirmed identity must be established empirically.
  const generated = await admin.auth.admin.generateLink({
    type: "signup",
    email: adminEmail,
    password: `Local-Test-${suffix}-Bb2!`,
    options: { redirectTo: "http://localhost:3000/auth/callback" },
  });
  report("GENERATE_LINK_FOR_ADMIN_CREATED_USER", {
    succeeded: !generated.error,
    hasActionLink: Boolean(generated.data?.properties?.action_link),
    hasHashedToken: Boolean(generated.data?.properties?.hashed_token),
    errorCode: generated.error?.code ?? null,
    errorMessage: generated.error?.message ?? null,
  });
} finally {
  const cleanup = await Promise.all(createdUserIds.map((id) => admin.auth.admin.deleteUser(id)));
  const failed = cleanup.find((result) => result.error)?.error;
  if (failed) throw new Error(`Disposable Auth experiment cleanup failed: ${failed.message}`);
}
