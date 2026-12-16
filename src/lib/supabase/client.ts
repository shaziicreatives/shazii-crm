import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

let browserClient: SupabaseClient | undefined;

export function createClient(): SupabaseClient {
  if (browserClient) return browserClient;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://epsdalzdpelqdnwhymvy.supabase.co";
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVwc2RhbHpkcGVscWRud2h5bXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0NDY0NzcsImV4cCI6MjExMzAyMjQ3N30.QMMFWbSbiAb4kX6A1U14VDeVmXSx931wcdCbxg-DO40";
  if (!url || !key) throw new Error("Supabase URL and publishable/anon key are required.");
  browserClient = createBrowserClient(url, key);
  return browserClient;
}
