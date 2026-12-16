import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/lib/neon/auth";
import { DashboardShell } from "./dashboard-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Enforce authentication on the server as well as in the client shell.
  // This prevents direct URL access from rendering protected dashboard HTML.
  const { data: session, error } = await auth.getSession();
  if (error || !session?.user) {
    redirect("/login");
  }

  return <DashboardShell>{children}</DashboardShell>;
}
