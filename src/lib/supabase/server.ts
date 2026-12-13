import { createClient as createNeonClient } from "@neon/neon-js/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

export async function createClient(): Promise<SupabaseClient> {
  const cookieStore = await cookies();

  return createNeonClient({
    auth: {
      url: process.env.NEON_AUTH_BASE_URL!,
      fetchOptions: {
        headers: {
          Cookie: cookieStore.getAll().map(({ name, value }) => `${name}=${value}`).join('; '),
        },
      },
    },
    dataApi: {
      url: process.env.NEON_DATA_API_URL!,
    },
  }) as unknown as SupabaseClient;
}
