import { auth } from "@/lib/neon/auth";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const { data: session, error: sessionError } = await auth.getSession();

    if (sessionError || !session?.user) {
      return Response.json({ error: "Please sign in again." }, { status: 401 });
    }

    // Better Auth's session cookie is opaque. The Data API requires the
    // signed JWT returned by Neon Auth's /token endpoint.
    const getSignedToken = auth.token as unknown as () => Promise<{
      data: { token: string } | null;
      error?: unknown;
    }>;
    const { data: tokenData, error: tokenError } = await getSignedToken();

    if (tokenError || !tokenData?.token) {
      console.error("[Account bootstrap] Could not obtain Neon JWT:", tokenError);
      return Response.json(
        { error: "Your session could not be verified. Please sign in again." },
        { status: 401 },
      );
    }

    const dataApiUrl =
      process.env.NEON_DATA_API_URL || process.env.NEXT_PUBLIC_NEON_DATA_API_URL;
    if (!dataApiUrl) {
      console.error("[Account bootstrap] NEON_DATA_API_URL is not configured.");
      return Response.json(
        { error: "Workspace service is not configured. Please contact support." },
        { status: 500 },
      );
    }

    const response = await fetch(
      `${dataApiUrl.replace(/\/+$/, "")}/rpc/bootstrap_account`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenData.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_full_name: null }),
        cache: "no-store",
      },
    );

    if (!response.ok) {
      const detail = await response.text();
      console.error("[Account bootstrap] Data API rejected request:", response.status, detail);
      return Response.json(
        { error: "Your workspace could not be prepared. Please sign in again." },
        { status: response.status >= 500 ? 502 : response.status },
      );
    }

    const accountId = await response.json();
    return Response.json({ success: true, accountId });
  } catch (error) {
    console.error("[Account bootstrap] Unexpected error:", error);
    return Response.json(
      { error: "Workspace setup failed. Please try again." },
      { status: 500 },
    );
  }
}
