import { LoginForm } from "@/app/login/login-form";
import { getSupabasePublicEnv } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

export default function RegisterPage() {
  let authConfigured = false;
  try {
    getSupabasePublicEnv();
    authConfigured = true;
  } catch {
    authConfigured = false;
  }
  return <LoginForm initialMode="sign-up" authConfigured={authConfigured} />;
}
