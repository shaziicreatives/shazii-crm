import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  user: null as { id: string } | null,
  getUser: vi.fn(async () => ({ data: { user: null as { id: string } | null } })),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: mocks.getUser,
    },
  }),
}));

const { default: proxy } = await import("./proxy");

describe("Supabase proxy", () => {
  beforeEach(() => {
    mocks.user = null;
    mocks.getUser.mockImplementation(async () => ({
      data: { user: mocks.user },
    }));
  });

  it("redirects unauthenticated dashboard visitors to login", async () => {
    const request = new NextRequest("https://app.test/dashboard");
    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.test/login");
  });

  it("keeps public pages and the WhatsApp webhook open", async () => {
    const loginResponse = await proxy(
      new NextRequest("https://app.test/login"),
    );
    const webhookResponse = await proxy(
      new NextRequest("https://app.test/api/whatsapp/webhook"),
    );

    expect(loginResponse.status).toBe(200);
    expect(webhookResponse.status).toBe(200);
  });

  it("rejects unauthenticated private API requests", async () => {
    const response = await proxy(
      new NextRequest("https://app.test/api/ai/config"),
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("redirects signed-in users away from auth pages", async () => {
    mocks.user = { id: "user-1" };
    const response = await proxy(
      new NextRequest("https://app.test/login"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.test/dashboard");
  });
});
