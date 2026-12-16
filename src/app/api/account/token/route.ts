import { auth } from "@/lib/neon/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { data: session, error: sessionError } = await auth.getSession();
    if (sessionError || !session?.user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Mint a Neon Data API JWT on the server. The browser's cached session
    // identifier is opaque and must never be sent to PostgREST as a JWT.
    const getSignedToken = auth.token as unknown as () => Promise<{
      data: { token: string } | null;
      error?: unknown;
    }>;
    const { data, error } = await getSignedToken();

    if (error || !data?.token || data.token.split(".").length !== 3) {
      console.error("[Account token] Failed to obtain a valid Neon JWT:", error);
      return Response.json({ error: "Unable to obtain a database token." }, { status: 401 });
    }

    return Response.json(
      { token: data.token },
      { headers: { "Cache-Control": "private, no-store, max-age=0" } },
    );
  } catch (error) {
    console.error("[Account token] Unexpected error:", error);
    return Response.json({ error: "Unable to obtain a database token." }, { status: 500 });
  }
}
