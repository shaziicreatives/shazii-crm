"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MessageSquare, CheckCircle, ArrowLeft } from "lucide-react";

const ACCOUNT_EMAIL = "imat2025maths2829@gmail.com";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState(ACCOUNT_EMAIL);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      // Neon Managed Auth's Email OTP password-reset endpoint.
      const response = await fetch("/api/auth/forget-password/email-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.message || result.error || "Could not send the password reset code.");
      }
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the password reset code.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            {success ? <CheckCircle className="h-6 w-6 text-primary" /> : <MessageSquare className="h-6 w-6 text-primary" />}
          </div>
          <CardTitle className="text-xl text-foreground">
            {success ? "Check your email" : "Reset password"}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {success
              ? `A password reset code has been requested for ${email}. Check your inbox and Spam folder.`
              : "Enter your account email. We’ll send you a one-time reset code."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!success && (
            <form onSubmit={handleReset} className="flex flex-col gap-4">
              {error && <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">{error}</div>}
              <div className="flex flex-col gap-2">
                <Label htmlFor="email" className="text-muted-foreground">Account email</Label>
                <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </div>
              <Button type="submit" disabled={loading} className="mt-2 h-10 w-full">
                {loading ? "Sending..." : "Send reset code"}
              </Button>
            </form>
          )}
          {success && (
            <Link href="/reset-password">
              <Button className="w-full">Enter reset code</Button>
            </Link>
          )}
          <Link href="/login" className="mt-6 flex items-center justify-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" /> Back to sign in
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
