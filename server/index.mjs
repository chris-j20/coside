import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs"
import { extname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createFeed } from "./feed.mjs"
import { api } from "./api.mjs"
import { createUsageTracker } from "./usage.mjs"

const port = Number(process.env.COSIDE_PORT || 4317)
const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".woff2": "font/woff2",
}
const installAssets = new Set(["/manifest.webmanifest", "/coside-192.png", "/coside-512.png"])
if (!existsSync(join(dist, "index.html"))) {
  console.error("Build Coside first with npm run build.")
  process.exit(1)
}

const history = { home: process.env.COSIDE_HISTORY_HOME }
const feed = createFeed(history)
const usage = createUsageTracker(history)
const server = createServer((request, response) => {
  if (api(request, response, feed, usage)) return

  const path = request.url?.split("?")[0]
  const installAsset = installAssets.has(path)
  const fileName = path === "/" ? "index.html" : installAsset || /^\/assets\/[\w.-]+$/.test(path) ? path.slice(1) : ""
  const file = join(dist, fileName)
  if (request.method !== "GET" || !fileName || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end()
    return
  }

  const html = fileName === "index.html"
  const nonce = html ? randomBytes(16).toString("base64") : ""
  const stylePolicy = nonce ? `'self' 'nonce-${nonce}'` : "'self'"
  response.writeHead(200, {
    "Content-Type": contentTypes[extname(file)] || "application/octet-stream",
    "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src ${stylePolicy}; img-src 'self'; manifest-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": html || installAsset ? "no-cache" : "public, max-age=31536000, immutable",
  })
  if (html) {
    try {
      response.end(readFileSync(file, "utf8").replace("__COSIDE_STYLE_NONCE__", nonce))
    } catch {
      response.destroy()
    }
    return
  }
  createReadStream(file).on("error", () => response.destroy()).pipe(response)
})
server.on("close", feed.close)
server.on("close", usage.close)
server.listen(port, "127.0.0.1", () => console.log(`Coside · http://127.0.0.1:${server.address().port}`))
