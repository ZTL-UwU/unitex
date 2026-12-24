// Static files, test documents and a caching range proxy for the TeX bundle.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join, normalize, relative } from "node:path";
import { gzipSync } from "node:zlib";

const here = import.meta.dirname;
const UPSTREAM = "https://bundles.texyon.org/texlive2026.ttb";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".gz": "application/gzip" };
const SKIP = /(^|\/)(main|hott-online|cover-.*)\.pdf$|\.(xdv|aux|log|fls|fdb_latexmk|blg|toc|lof|lot|synctex\.gz)$/;

export function listFiles(root, dir = root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name === ".git") return [];
    return entry.isDirectory() ? listFiles(root, path) : [relative(root, path)];
  });
}

/** @param {{docs: string, cache: string, samples?: string}} dirs */
export async function serve({ docs, cache, samples }, port = 0) {
  mkdirSync(cache, { recursive: true });
  const stats = { requests: 0, bytes: 0, upstream: 0, ranges: [] };
  const inflight = new Map();

  async function range(header) {
    const key = createHash("sha256").update(header).digest("hex").slice(0, 24);
    const file = join(cache, key);
    if (existsSync(file)) return readFileSync(file);
    if (!inflight.has(header)) {
      inflight.set(header, (async () => {
        const response = await fetch(UPSTREAM, { headers: { Range: header } });
        if (response.status !== 206) throw new Error(`upstream said ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        stats.upstream++;
        writeFileSync(file, bytes);
        return bytes;
      })().finally(() => inflight.delete(header)));
    }
    return inflight.get(header);
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const path = decodeURIComponent(url.pathname);
    const send = (status, body, headers = {}) => {
      response.writeHead(status, { "cache-control": "no-cache", ...headers });
      response.end(body);
    };
    try {
      if (path.startsWith("/bundle/")) {
        const mode = path.split("/")[2];
        stats.requests++;
        if (mode === "down") return request.socket.destroy();
        if (mode === "404") return send(404, "no");
        if (mode === "whole") return send(200, Buffer.alloc(100_000));
        const header = request.headers.range;
        if (!header) return send(400, "range needed");
        if (mode === "index-only" && stats.requests > 2) return request.socket.destroy();
        const bytes = await range(header);
        stats.bytes += bytes.length;
        stats.ranges.push(header);
        if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 100));
        return send(206, bytes, { "content-range": `${header.replace("=", " ")}/1929938955` });
      }
      if (path.startsWith("/doc/")) {
        const [, , name, ...rest] = path.split("/");
        const root = name.startsWith("sample:") ? join(samples, name.slice(7)) : join(docs, name);
        if (rest[0] === "index.json" && rest.length === 1) {
          const files = listFiles(root).filter((file) => url.searchParams.has("all") || !SKIP.test(file) || name.startsWith("sample:"));
          return send(200, JSON.stringify(files.map((file) => [file, statSync(join(root, file)).size])), { "content-type": "application/json" });
        }
        return send(200, readFileSync(join(root, normalize("/" + rest.join("/")))));
      }
      const file = path.startsWith("/texyon/")
        ? join(here, "node_modules/@texyon/wasm/dist", normalize(path.slice(7)))
        : join(here, "harness", normalize(path === "/" ? "/index.html" : path));
      const bytes = readFileSync(file);
      const etag = `"${bytes.length}"`;
      if (request.headers["if-none-match"] === etag) return send(304, null, { etag });
      return send(200, bytes, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", etag });
    } catch (error) {
      if (!response.headersSent) send(error.code === "ENOENT" ? 404 : 502, String(error));
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, stats, close: () => { server.closeAllConnections(); server.close(); } };
}
export { gzipSync };
