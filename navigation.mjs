// Only the application shell may be opened by a cross-site top-level navigation.
// Host, origin and the independent source-device check remain mandatory.
export function shellNavigation(req) {
  return req.method === "GET" && req.url === "/" &&
    req.headers["sec-fetch-mode"] === "navigate" &&
    req.headers["sec-fetch-dest"] === "document" &&
    req.headers.origin === undefined;
}
