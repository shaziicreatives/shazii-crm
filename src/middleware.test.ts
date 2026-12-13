import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  options: undefined as unknown,
  handler: vi.fn(),
}));

vi.mock("@/lib/neon/auth", () => ({
  auth: {
    middleware: (options: unknown) => {
      mocks.options = options;
      return mocks.handler;
    },
  },
}));

const { default: proxy } = await import("./proxy");

describe("Neon Auth proxy", () => {
  beforeEach(() => {
    mocks.handler.mockReset();
    mocks.handler.mockResolvedValue(NextResponse.next());
  });

  it("protects dashboard routes and keeps public endpoints open", () => {
    expect(mocks.options).toEqual({
      loginUrl: "/login",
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
  });

  it("delegates the incoming request to Neon Auth middleware", async () => {
    const request = new NextRequest("https://app.test/dashboard");
    await proxy(request);
    expect(mocks.handler).toHaveBeenCalledWith(request);
  });
});
