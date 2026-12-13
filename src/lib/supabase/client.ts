import { createClient as createNeonClient } from "@neon/neon-js/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";

// One Neon client shared across the browser session.
let browserClient: SupabaseClient | undefined;

export function createClient(): SupabaseClient {
  if (browserClient) return browserClient;

  const authUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/auth`
      : process.env.NEXT_PUBLIC_NEON_AUTH_URL!;

  browserClient = createNeonClient({
    auth: { url: authUrl },
    dataApi: { url: process.env.NEXT_PUBLIC_NEON_DATA_API_URL! },
  }) as unknown as SupabaseClient;

  return browserClient;
}
