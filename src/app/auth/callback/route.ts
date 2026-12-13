// Neon Auth handles verification and recovery callbacks through /api/auth.
// This route only validates the in-app destination and forwards the browser.
import { safeNextPath, relativeRedirect } from "@/lib/auth/callback";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  return relativeRedirect(safeNextPath(searchParams.get("next")));
}
