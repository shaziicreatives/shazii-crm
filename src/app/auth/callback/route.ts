// Neon Auth handles verification and recovery callbacks through /api/auth.
// This route bootstraps the CRM profile and syncs the verified email claim.
import { safeNextPath, relativeRedirect } from "@/lib/auth/callback";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const supabase = await createClient();

  // Both RPCs are safe to retry. If the callback has no authenticated
  // session, the dashboard proxy will send the visitor to the login page.
  await supabase.rpc("bootstrap_account", { p_full_name: null });
  await supabase.rpc("sync_profile_email");

  return relativeRedirect(safeNextPath(searchParams.get("next")));
}
