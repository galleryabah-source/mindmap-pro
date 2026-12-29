import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

function redirectTo(request: NextRequest, pathname: string, error?: string) {
  const destination = request.nextUrl.clone();
  destination.pathname = pathname;
  destination.search = "";
  destination.hash = "";
  if (error) destination.searchParams.set("error", error);
  return NextResponse.redirect(destination);
}

export async function GET(request: NextRequest) {
  const tokenHash = request.nextUrl.searchParams.get("token_hash");
  const tokenType = request.nextUrl.searchParams.get("type");
  const code = request.nextUrl.searchParams.get("code");

  // Server-rendered confirmation links use a token hash and establish the
  // session through the cookie-aware Supabase SSR client.
  if (tokenHash && tokenType === "email") {
    try {
      const supabase = await createClient();
      const { error } = await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        type: "email",
      });
      if (!error) return redirectTo(request, "/dashboard");
    } catch {
      // Keep token and provider details out of the redirect response.
    }
    return redirectTo(request, "/login", "auth_callback");
  }

  // Preserve the existing PKCE callback for the current public signup flow.
  if (code) {
    try {
      const supabase = await createClient();
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) return redirectTo(request, "/dashboard");
    } catch {
      // Keep provider details out of the redirect response.
    }
  }

  return redirectTo(request, "/login", "auth_callback");
}
