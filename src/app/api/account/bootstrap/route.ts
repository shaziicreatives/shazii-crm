import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return Response.json({ error: "Please sign in again." }, { status: 401 });

    const { data: accountId, error } = await supabase.rpc("bootstrap_account", { p_full_name: user.user_metadata?.full_name ?? null });
    if (error) {
      console.error("[Account bootstrap] Supabase RPC failed:", error);
      return Response.json({ error: "Your workspace could not be prepared. Please try again." }, { status: 500 });
    }
    return Response.json({ success: true, accountId });
  } catch (error) {
    console.error("[Account bootstrap] Unexpected error:", error);
    return Response.json({ error: "Workspace setup failed. Please try again." }, { status: 500 });
  }
}
