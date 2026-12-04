export function shouldRedirectAppNavigation(request: Request): boolean {
  if (request.method !== "GET") return false;

  const { pathname } = new URL(request.url);
  if (
    pathname === "/" ||
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/assets" ||
    pathname.startsWith("/assets/") ||
    /\.[^/]+$/.test(pathname)
  ) {
    return false;
  }

  return request.headers.get("accept")?.includes("text/html") ?? false;
}
