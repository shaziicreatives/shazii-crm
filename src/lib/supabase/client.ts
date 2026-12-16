import { createClient as createNeonClient } from "@neon/neon-js/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";

// Public Neon Data API endpoint. Cloudflare Worker vars are runtime-only and
// are not guaranteed to be inlined into the browser bundle by Next.js.
const NEON_DATA_API_URL =
  process.env.NEXT_PUBLIC_NEON_DATA_API_URL ||
  "https://ep-fragrant-tree-bidsm9mt.apirest.c-5.ap-southeast-1.aws.neon.tech/neondb/rest/v1";

// One Neon client shared across the browser session.
let browserClient: SupabaseClient | undefined;

async function getSignedDataApiToken(): Promise<string> {
  const response = await fetch("/api/account/token", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
  });

  const result = (await response.json().catch(() => ({}))) as {
    token?: string;
    error?: string;
  };

  if (!response.ok || !result.token) {
    throw new Error(result.error || "Unable to verify your database session. Please sign in again.");
  }

  return result.token;
}

export function createClient(): SupabaseClient {
  if (browserClient) return browserClient;

  const authUrl =
    typeof window !== "undefined"
      ? new URL("/api/auth", window.location.origin).toString()
      : process.env.NEXT_PUBLIC_NEON_AUTH_URL ||
        "https://ep-fragrant-tree-bidsm9mt.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth";

  browserClient = createNeonClient({
    auth: { url: authUrl },
    // Use a server-minted Neon JWT for each Data API request rather than
    // forwarding the opaque browser session identifier.
    dataApi: {
      url: NEON_DATA_API_URL,
      getToken: getSignedDataApiToken,
    },
  }) as unknown as SupabaseClient;

  return browserClient;
}
