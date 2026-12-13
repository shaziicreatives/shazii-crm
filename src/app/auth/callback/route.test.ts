import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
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
  mocks.createClient.mockReset().mockResolvedValue({ rpc: mocks.rpc });
});

describe("GET /auth/callback", () => {
  it("bootstraps the Neon profile and redirects to a validated next path", async () => {
    const res = await GET(request("next=%2Freset-password"));

    expect(mocks.rpc).toHaveBeenNthCalledWith(1, "bootstrap_account", { p_full_name: null });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "sync_profile_email");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/reset-password");
  });

  it("defaults next to /dashboard when absent", async () => {
    const res = await GET(request());
    expect(res.headers.get("location")).toBe("/dashboard");
  });

  it("refuses off-origin and malformed next paths", async () => {
    for (const next of ["//evil.example", "https://evil.example", "/\\x"]) {
      const res = await GET(request(`next=${encodeURIComponent(next)}`));
      expect(res.headers.get("location")).toBe("/dashboard");
    }
  });

  it("keeps redirects relative for reverse proxies", async () => {
    const res = await GET(request("next=%2Fjoin%2Ftoken-1"));
    expect(res.headers.get("location")).toBe("/join/token-1");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("does not block a redirect if profile sync is not needed or fails", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "No active session" } });
    const res = await GET(request("next=%2Fdashboard"));
    expect(res.headers.get("location")).toBe("/dashboard");
  });
});
