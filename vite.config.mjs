import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"
import { createFeed } from "./server/feed.mjs"
import { api } from "./server/api.mjs"
import { createUsageTracker } from "./server/usage.mjs"

export default defineConfig({
  build: { assetsInlineLimit: 0 },
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [tailwindcss(), {
    name: "coside-local-feed",
    configureServer(server) {
      const feed = createFeed()
      const usage = createUsageTracker()
      server.httpServer?.once("close", feed.close)
      server.httpServer?.once("close", usage.close)
      server.middlewares.use((request, response, next) => {
        if (!api(request, response, feed, usage)) next()
      })
    },
  }],
})
