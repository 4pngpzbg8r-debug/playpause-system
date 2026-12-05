import { describe, expect, it } from "vitest";
import { shouldRedirectAppNavigation } from "../server/appFallback";

function request(path: string, options: RequestInit = {}) {
  return new Request(`https://playpause.test${path}`, {
    headers: { accept: "text/html" },
    ...options,
  });
}

describe("app navigation fallback", () => {
  it("redirects unknown document paths to the single-page app", () => {
    expect(shouldRedirectAppNavigation(request("/dashboard"))).toBe(true);
    expect(shouldRedirectAppNavigation(request("/cafe/orders/123"))).toBe(true);
  });

  it("does not redirect API, asset, or file requests", () => {
    expect(shouldRedirectAppNavigation(request("/api/public/me"))).toBe(false);
    expect(shouldRedirectAppNavigation(request("/assets/app.js"))).toBe(false);
    expect(shouldRedirectAppNavigation(request("/favicon.ico"))).toBe(false);
  });

  it("does not redirect the homepage or non-document requests", () => {
    expect(shouldRedirectAppNavigation(request("/"))).toBe(false);
    expect(shouldRedirectAppNavigation(request("/dashboard", { method: "POST" }))).toBe(false);
    expect(
      shouldRedirectAppNavigation(
        request("/dashboard", { headers: { accept: "application/json" } }),
      ),
    ).toBe(false);
  });

  it("redirects direct browser and wildcard GET requests", () => {
    expect(
      shouldRedirectAppNavigation(
        request("/dashboard", { headers: { accept: "*/*" } }),
      ),
    ).toBe(true);
  });
});
