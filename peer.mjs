// An optional second UI can only act from the configured phone itself.
export function peerGate(origin, {address, phone, port}) {
  if (origin && (!phone || !/^https?:\/\//.test(origin) || new URL(origin).origin !== origin))
    throw Error("Invalid POCKET_UI_ORIGIN");
  const host = address + ":" + port;
  return (req, res) => {
    const source = req.socket.remoteAddress;
    const method = /^\/events(?:\/[a-f0-9-]{36})?$/.test(req.url) ? "GET"
      : ["/api","/upload"].includes(req.url) ? "POST" : null;
    if (!origin || !method || source !== phone || req.headers.host !== host ||
        req.headers.origin !== origin || ![method,"OPTIONS"].includes(req.method)) return false;
    res.setHeader("Access-Control-Allow-Origin",origin);
    res.setHeader("Vary","Origin");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods",method);
      res.setHeader("Access-Control-Allow-Headers","Content-Type, X-Pocket, X-File-Name, Last-Event-ID, Cache-Control");
      res.setHeader("Access-Control-Max-Age","600");
    }
    return true;
  };
}
