import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  getUser: vi.fn(),
  createClient: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

import { GET } from "./route";

function request(query = ""): Request {
  return new Request(`http://localhost:3000/auth/callback${query ? `?${query}` : ""}`);
}

beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  mocks.exchangeCodeForSession.mockReset().mockResolvedValue({ data: { session: {} }, error: null });
  mocks.verifyOtp.mockReset().mockResolvedValue({ data: { session: {} }, error: null });
  mocks.getUser.mockReset().mockResolvedValue({
    data: { user: { id: "user-1", user_metadata: { full_name: "Test User" } } },
    error: null,
  });
  mocks.createClient.mockReset().mockResolvedValue({
    auth: {
      exchangeCodeForSession: mocks.exchangeCodeForSession,
      verifyOtp: mocks.verifyOtp,
      getUser: mocks.getUser,
    },
    rpc: mocks.rpc,
  });
});

describe("GET /auth/callback", () => {
  it("exchanges the PKCE code before bootstrapping and redirects to a validated next path", async () => {
    const res = await GET(request("code=one-time-code&next=%2Freset-password"));

    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith("one-time-code");
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, "bootstrap_account", {
      p_full_name: "Test User",
    });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "sync_profile_email");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/reset-password");
  });

  it("verifies token-hash email templates", async () => {
    const res = await GET(request("token_hash=hashed-token&type=recovery&next=%2Freset-password"));

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: "hashed-token",
      type: "recovery",
    });
    expect(res.headers.get("location")).toBe("/reset-password");
  });

  it("sends Supabase link errors back to login", async () => {
    const res = await GET(request("error=access_denied&error_code=otp_expired"));
    expect(res.headers.get("location")).toBe("/login?error=link_expired");
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("rejects callbacks without a credential", async () => {
    const res = await GET(request("next=%2Fdashboard"));
    expect(res.headers.get("location")).toBe("/login?error=link_invalid");
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("redirects to login if the one-time code cannot be exchanged", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({
      data: { session: null },
      error: { message: "Code verifier not found" },
    });
    const res = await GET(request("code=bad-code"));
    expect(res.headers.get("location")).toBe("/login?error=link_invalid");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("defaults next to /dashboard when absent", async () => {
    const res = await GET(request("code=one-time-code"));
    expect(res.headers.get("location")).toBe("/dashboard");
  });

  it("refuses off-origin and malformed next paths", async () => {
    for (const next of ["//evil.example", "https://evil.example", "/\\\\x"]) {
      const res = await GET(request(`code=one-time-code&next=${encodeURIComponent(next)}`));
      expect(res.headers.get("location")).toBe("/dashboard");
    }
  });

  it("keeps redirects relative for reverse proxies", async () => {
    const res = await GET(request("code=one-time-code&next=%2Fjoin%2Ftoken-1"));
    expect(res.headers.get("location")).toBe("/join/token-1");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("does not block a valid email link if profile sync fails", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "Retry later" } });
    const res = await GET(request("code=one-time-code&next=%2Fdashboard"));
    expect(res.headers.get("location")).toBe("/dashboard");
  });
});
