import { safeNextPath, relativeRedirect, parseEmailLink, parseSupabaseError, loginFailurePath } from "@/lib/auth/callback";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Supabase email links land here before they reach the destination page.
 * Exchange the one-time PKCE code (or verify a token-hash template link)
 * first so the browser receives a recovery/confirmation session.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const failure = parseSupabaseError(searchParams);
  if (failure) return relativeRedirect(loginFailurePath(failure));

  const link = parseEmailLink(searchParams);
  if (!link) return relativeRedirect(loginFailurePath("link_invalid"));

  const supabase = await createClient();
  const result =
    link.kind === "code"
      ? await supabase.auth.exchangeCodeForSession(link.code)
      : await supabase.auth.verifyOtp({
          token_hash: link.tokenHash,
          type: link.type,
        });

  if (result.error) {
    console.error("[auth/callback] email link verification failed:", result.error.message);
    return relativeRedirect(loginFailurePath("link_invalid"));
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    console.error("[auth/callback] verified link did not create a session:", userError?.message);
    return relativeRedirect(loginFailurePath("link_invalid"));
  }

  // These RPCs are idempotent and keep the CRM profile in sync after
  // confirmation/recovery. Do not block a valid email link on a retryable
  // profile-sync failure; the authenticated app can retry bootstrap.
  await supabase.rpc("bootstrap_account", {
    p_full_name: user.user_metadata?.full_name ?? null,
  });
  await supabase.rpc("sync_profile_email");

  return relativeRedirect(safeNextPath(searchParams.get("next")));
}
