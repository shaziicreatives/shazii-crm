import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://epsdalzdpelqdnwhymvy.supabase.co";
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVwc2RhbHpkcGVscWRud2h5bXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0NDY0NzcsImV4cCI6MjExMzAyMjQ3N30.QMMFWbSbiAb4kX6A1U14VDeVmXSx931wcdCbxg-DO40";
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const { data: { user } } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  const publicPaths = ["/", "/login", "/signup", "/forgot-password", "/reset-password", "/auth/callback", "/join"];
  const isPublic = publicPaths.some((p) => path === p || (p !== "/" && path.startsWith(p + "/"))) ||
    path === "/api/whatsapp/webhook" || path.startsWith("/api/automations/cron") || path.startsWith("/api/v1");
  const isAuthPage = ["/login", "/signup", "/forgot-password", "/reset-password"].includes(path);
  if (!user && !isPublic && !path.startsWith("/api/")) {
    const target = request.nextUrl.clone();
    target.pathname = "/login";
    target.search = "";
    const redirect = NextResponse.redirect(target);
    response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
    return redirect;
  }
  if (user && isAuthPage) {
    const target = request.nextUrl.clone();
    target.pathname = "/dashboard";
    target.search = "";
    const redirect = NextResponse.redirect(target);
    response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
    return redirect;
  }
  if (!user && path.startsWith("/api/") && !isPublic) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return response;
}

export default proxy;

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
