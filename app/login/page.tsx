import { LoginForm } from "./login-form";
import { getSupabasePublicEnv } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  let authConfigured = false;
  try {
    getSupabasePublicEnv();
    authConfigured = true;
  } catch {
    authConfigured = false;
  }
  return <LoginForm authConfigured={authConfigured} />;
}
