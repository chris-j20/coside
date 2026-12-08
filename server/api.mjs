import { uuid } from "../src/lib/claude-import.mjs"

const loopback = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/
const tailnetAccess = {
  origin: process.env.COSIDE_TAILNET_ORIGIN,
  login: process.env.COSIDE_TAILSCALE_USER?.trim().toLowerCase(),
}

function requestOrigin({ headers }, access) {
  const forwardedHost = headers["x-forwarded-host"]
  if (!forwardedHost && loopback.test(headers.host || "")) return `http://${headers.host}`

  const allowed = access.origin && URL.parse(access.origin)
  const login = headers["tailscale-user-login"]
  // The server binds to loopback, and Tailscale Serve replaces incoming identity headers.
  if (allowed?.protocol === "https:" && allowed.host === forwardedHost &&
    headers["x-forwarded-proto"] === "https" && access.login && typeof login === "string" &&
    login.toLowerCase() === access.login) return allowed.origin
}


function send(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })
  response.end(JSON.stringify(payload))
}

async function writeRequest(request, response, apply, kind, expectedOrigin) {
  const importing = kind === "import"
  const maxBytes = importing ? 8 * 1024 * 1024 : kind === "note" ? 1024 * 1024 : 4096
  if (request.headers.origin !== expectedOrigin ||
      request.headers["content-type"] !== "application/json") {
    send(response, 403, { error: importing ? "Open Coside directly to import a file." : "Open Coside directly to update a chat." })
    return
  }
  try {
    const chunks = []
    let size = 0
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > maxBytes) {
        send(response, 413, { error: importing ? "This metadata import is too large." : "This chat update is too large." })
        return
      }
      chunks.push(chunk)
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    send(response, 200, await apply(value))
  } catch (error) {
    const message = error instanceof SyntaxError ? (importing ? "This file is not valid JSON." : "This chat update is not valid JSON.") :
      error.code ? (importing ? "Coside couldn’t save your import on this Mac." : "Coside couldn’t save the chat update on this Mac.") : error.message
    send(response, 400, { error: message })
  }
}

function isSameOriginRead(request, expectedOrigin) {
  const origin = request.headers.origin
  const site = request.headers["sec-fetch-site"]
  return (!origin || origin === expectedOrigin) && (!site || ["same-origin", "none"].includes(site))
}

async function readTranscript(request, response, feed, expectedOrigin) {
  if (!isSameOriginRead(request, expectedOrigin)) {
    send(response, 403, { error: "Open Coside directly to read a chat." })
    return
  }
  const params = new URLSearchParams(request.url.split("?")[1])
  const id = params.get("id")
  const kind = params.get("kind")
  const limit = Number(params.get("limit") ?? 40)
  const before = params.get("before")
  const [, source, rawOffset] = /^(file|index):(\d{1,16})$/.exec(before ?? "") ?? []
  const offset = Number(rawOffset)
  if (!uuid.test(id) || !["codex", "code"].includes(kind) || !Number.isInteger(limit) || limit < 1 || limit > 60 ||
      (before !== null && (!Number.isSafeInteger(offset) || (kind === "code" && source !== "file")))) {
    send(response, 400, { error: "Choose a local chat and a valid transcript page." })
    return
  }
  try {
    await feed.ready
    const page = feed.transcript(kind, id, before === null ? null : { source, offset }, limit)
    send(response, page ? 200 : 404, page ?? { error: "This chat is no longer in the feed." })
  } catch {
    send(response, 503, { error: "The transcript couldn’t be read. Try again." })
  }
}

async function readCalendar(request, response, feed, expectedOrigin) {
  if (!isSameOriginRead(request, expectedOrigin)) {
    send(response, 403, { error: "Open Coside directly to read chat activity." })
    return
  }
  const params = new URLSearchParams(request.url.split("?")[1])
  const start = Number(params.get("start"))
  const end = Number(params.get("end"))
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start || end - start > 367 * 86_400_000) {
    send(response, 400, { error: "Choose a calendar period of up to a year." })
    return
  }
  try {
    await feed.ready
    send(response, 200, await feed.calendar(start, end))
  } catch {
    send(response, 503, { error: "Chat activity couldn’t be read. Try again." })
  }
}

async function readUsage(request, response, usage, expectedOrigin) {
  if (!isSameOriginRead(request, expectedOrigin)) {
    send(response, 403, { error: "Open Coside directly to read usage." })
    return
  }
  const params = new URLSearchParams(request.url.split("?")[1])
  const start = Number(params.get("start"))
  const end = Number(params.get("end"))
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start || end - start > 31 * 86_400_000 || end > 8.64e15) {
    send(response, 400, { error: "Choose a usage period of up to 31 days." })
    return
  }
  try {
    send(response, 200, await usage.read(start, end))
  } catch {
    send(response, 503, { error: "Usage history couldn’t be read. Try again." })
  }
}

export function api(request, response, feed, usage, access = tailnetAccess) {
  const route = request.url?.split("?")[0]
  if (!route?.startsWith("/api/")) return false

  const expectedOrigin = requestOrigin(request, access)
  if (!expectedOrigin) {
    send(response, 403, { error: "Open Coside on this Mac or connect with the allowed Tailscale account." })
  } else if (request.method === "GET" && route === "/api/chats") {
    const ready = request.url?.endsWith("?refresh=1") ? feed.refresh() : feed.ready
    void ready.then(async () => {
      if (!isSameOriginRead(request, expectedOrigin)) return send(response, 403, { error: "Open Coside directly to read chats." })
      const snapshot = feed.snapshot()
      try {
        const { todos, todoError } = await feed.readTodos()
        const byChat = Map.groupBy(todos, (todo) => todo.chatKey)
        for (const chat of snapshot.chats) {
          const rows = byChat.get(`${chat.kind}:${chat.id}`)
          if (rows?.length) chat.todos = rows
        }
        send(response, 200, { ...snapshot, todoError })
      } catch {
        send(response, 200, { ...snapshot, todoError: "Coside couldn’t read its saved todos." })
      }
    })
  } else if (request.method === "GET" && route === "/api/transcript") {
    void readTranscript(request, response, feed, expectedOrigin)
  } else if (request.method === "GET" && route === "/api/calendar") {
    void readCalendar(request, response, feed, expectedOrigin)
  } else if (request.method === "GET" && route === "/api/usage") {
    void readUsage(request, response, usage, expectedOrigin)
  } else if (request.method === "GET" && route === "/api/health") {
    send(response, 200, { app: "Coside" })
  } else if (request.method === "POST" && route === "/api/claude") {
    void writeRequest(request, response, (value) => ({ count: feed.addClaude(value) }), "import", expectedOrigin)
  } else if (request.method === "PUT" && route === "/api/star") {
    void writeRequest(request, response, feed.setStarred, "mark", expectedOrigin)
  } else if (request.method === "PUT" && route === "/api/todo") {
    void writeRequest(request, response, feed.updateTodo, "todo", expectedOrigin)
  } else if (request.method === "PUT" && route === "/api/flag") {
    void writeRequest(request, response, feed.setFlagged, "mark", expectedOrigin)
  } else if (request.method === "PUT" && route === "/api/flag-note") {
    void writeRequest(request, response, feed.saveFlagNote, "note", expectedOrigin)
  } else {
    send(response, 404, { error: "Route not found." })
  }
  return true
}
