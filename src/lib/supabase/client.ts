import { createClient as createNeonClient } from "@neon/neon-js/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";

// Public Neon Data API endpoint. Cloudflare Worker vars are runtime-only and
// are not guaranteed to be inlined into the browser bundle by Next.js.
const NEON_DATA_API_URL =
  process.env.NEXT_PUBLIC_NEON_DATA_API_URL ||
  "https://ep-fragrant-tree-bidsm9mt.apirest.c-5.ap-southeast-1.aws.neon.tech/neondb/rest/v1";

// One Neon client shared across the browser session.
let browserClient: SupabaseClient | undefined;

export function createClient(): SupabaseClient {
  if (browserClient) return browserClient;

  const authUrl =
    typeof window !== "undefined"
      ? new URL("/api/auth", window.location.origin).toString()
      : process.env.NEXT_PUBLIC_NEON_AUTH_URL ||
        "https://ep-fragrant-tree-bidsm9mt.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth";

  // Neon Auth + Neon Data API are integrated by the SDK. The SDK obtains and
  // refreshes the correct Neon JWT automatically; do not inject the opaque
  // browser session cookie or configure the external-provider getToken hook.
  browserClient = createNeonClient({
    auth: { url: authUrl },
    dataApi: { url: NEON_DATA_API_URL },
  }) as unknown as SupabaseClient;

  return browserClient;
}
