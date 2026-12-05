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

  const accept = request.headers.get("accept")?.toLowerCase() ?? "";
  if (accept.includes("application/json") && !accept.includes("text/html")) return false;
  return accept === "" || accept.includes("text/html") || accept.includes("*/*");
}
