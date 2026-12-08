import assert from "node:assert/strict"
import { Readable } from "node:stream"
import { test } from "node:test"
import { api } from "../server/api.mjs"

const origin = "https://coside.example.ts.net:8819"
const login = "owner@example.com"
const access = { origin, login }
const forwarded = {
  host: "coside.example.ts.net:8819",
  "x-forwarded-host": "coside.example.ts.net:8819",
  "x-forwarded-proto": "https",
  "tailscale-user-login": login,
}
const feed = {
  ready: Promise.resolve(),
  snapshot: () => ({ chats: [] }),
  readTodos: async () => ({ todos: [] }),
  updateTodo: (value) => value,
}

function call(path, headers, options = {}) {
  return new Promise((resolve) => {
    const request = Object.assign(Readable.from([Buffer.from('{"id":"todo"}')]), {
      method: options.method ?? "GET", url: path, headers,
    })
    const response = {
      writeHead(status) { this.status = status },
      end(value) { resolve({ status: this.status, value: JSON.parse(value) }) },
    }
    assert.equal(api(request, response, feed, {}, options.access ?? access), true)
  })
}

test("Coside accepts loopback and the configured Serve identity only", async () => {
  assert.equal((await call("/api/chats", { host: "127.0.0.1:4319" })).status, 200)
  assert.equal((await call("/api/chats", forwarded)).status, 200)
  assert.equal((await call("/api/chats", forwarded, { access: {} })).status, 403)
  for (const changes of [
    { "tailscale-user-login": undefined },
    { "tailscale-user-login": "other@example.com" },
    { "x-forwarded-proto": "http" },
    { "x-forwarded-host": "other.example.ts.net:8819" },
    { host: "127.0.0.1:4319", "tailscale-user-login": undefined },
    { "sec-fetch-site": "cross-site" },
  ]) assert.equal((await call("/api/chats", { ...forwarded, ...changes })).status, 403)
})

test("Todo writes behind Serve require the exact HTTPS origin", async () => {
  const request = { ...forwarded, origin, "content-type": "application/json" }
  const options = { method: "PUT" }
  assert.deepEqual(await call("/api/todo", request, options), { status: 200, value: { id: "todo" } })
  assert.equal((await call("/api/todo", { ...request, origin: "http://127.0.0.1:4319" }, options)).status, 403)
})
