import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const supabase = await createClient();
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({ token: session.access_token }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
}
