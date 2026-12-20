import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

function send(req, res, body, packed) {
  res.setHeader("Vary", "Accept-Encoding");
  if (body.length > 768 && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers["accept-encoding"] || "")) {
    res.setHeader("Content-Encoding", "gzip");
    body = packed || gzipSync(body, { level: 3 });
  }
  res.setHeader("Content-Length", body.length);
  res.end(body);
}

// Only static code and artwork get long-lived versioned URLs.
export function assets(files,links) {
  const routes = new Map();
  let html = readFileSync(files["/"][1], "utf8");
  function add(url, mime, body, cache) {
    const packed = gzipSync(body);
    routes.set(url, (req, res) => {
      res.setHeader("Content-Type", mime);
      if (cache) res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      send(req, res, body, packed);
    });
  }
  for (const [url, [mime, file]] of Object.entries(files)) {
    if (url === "/") continue;
    const body = url==="/app.js" ? Buffer.from("const pocketLinks="+JSON.stringify(links)+";\n"+readFileSync(file,"utf8")) : readFileSync(file);
    const path = url + "?v=" + createHash("sha256").update(body).digest("hex").slice(0, 16);
    html = html.replaceAll('"' + url + '"', '"' + path + '"');
    add(url, mime, body, false);
    add(path, mime, body, true);
  }
  add("/", files["/"][0], Buffer.from(html), false);
  return routes;
}

export function sendRead(req, res, data) {
  send(req, res, Buffer.from(JSON.stringify(data)));
}
