import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export async function createClient() {
  const cookieStore = await cookies();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://epsdalzdpelqdnwhymvy.supabase.co";
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVwc2RhbHpkcGVscWRud2h5bXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0NDY0NzcsImV4cCI6MjExMzAyMjQ3N30.QMMFWbSbiAb4kX6A1U14VDeVmXSx931wcdCbxg-DO40";
  if (!url || !key) throw new Error("Supabase URL and publishable/anon key are required.");
  return createServerClient(url, key, {
    cookies: {
      getAll() { return cookieStore.getAll(); },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Server Components cannot write cookies; proxy refreshes sessions.
        }
      },
    },
  });
}
