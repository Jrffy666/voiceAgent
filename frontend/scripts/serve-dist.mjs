import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";

const port = Number(process.argv[2] ?? 5173);
const host = process.argv[3] ?? "127.0.0.1";
const root = resolve("dist");

const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
]);

function resolveRequestPath(url) {
  const pathname = decodeURIComponent(new URL(url, `http://${host}:${port}`).pathname);
  const normalized = normalize(pathname).replace(/^([/\\])+/, "");
  const requested = resolve(root, normalized);
  if (requested !== root && !requested.startsWith(`${root}${sep}`)) {
    return join(root, "index.html");
  }
  if (existsSync(requested) && !pathname.endsWith("/")) {
    return requested;
  }
  return join(root, "index.html");
}

const server = createServer((request, response) => {
  if (!request.url) {
    response.writeHead(400);
    response.end("Bad Request");
    return;
  }

  const filePath = resolveRequestPath(request.url);
  const contentType = contentTypes.get(extname(filePath)) ?? "application/octet-stream";
  response.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": filePath.endsWith("index.html") ? "no-store" : "public, max-age=31536000, immutable",
  });
  createReadStream(filePath).pipe(response);
});

server.listen(port, host, () => {
  console.log(`Serving ${root} at http://${host}:${port}/`);
});
