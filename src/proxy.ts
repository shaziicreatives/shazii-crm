import { auth } from "@/lib/neon/auth";

export default auth.middleware({
  loginUrl: "/login",
  basePath: "/api/auth",
  publicRoutes: [
    "/",
    "/login",
    "/signup",
    "/forgot-password",
    "/reset-password",
    "/auth/callback",
    "/join",
    "/api",
  ],
});

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
