import { auth } from "@/lib/neon/auth";

export default auth.middleware({
  loginUrl: "/login",
  publicRoutes: [
    "/",
    "/login",
    "/signup",
    "/forgot-password",
    "/reset-password",
    "/auth/callback",
    "/join",
    // Public machine-to-machine endpoints authenticate independently:
    // Meta verifies its webhook token/signature, cron checks its secret,
    // and the versioned API checks its own API keys.
    "/api/whatsapp/webhook",
    "/api/automations/cron",
    "/api/v1",
  ],
});

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
