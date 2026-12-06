import { uuid } from "../src/lib/claude-import.mjs"

const loopback = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/

function send(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  })
  response.end(JSON.stringify(payload))
}

async function writeRequest(request, response, apply, kind) {
  const importing = kind === "import"
  const maxBytes = importing ? 8 * 1024 * 1024 : kind === "note" ? 1024 * 1024 : 4096
  if (request.headers.origin !== `http://${request.headers.host}` ||
      request.headers["content-type"] !== "application/json") {
    send(response, 403, { error: importing ? "Open Coside locally to import a file." : "Open Coside locally to update a chat." })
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
    send(response, 200, apply(value))
  } catch (error) {
    const message = error instanceof SyntaxError ? (importing ? "This file is not valid JSON." : "This chat update is not valid JSON.") :
      error.code ? (importing ? "Coside couldn’t save your import on this Mac." : "Coside couldn’t save the chat update on this Mac.") : error.message
    send(response, 400, { error: message })
  }
}

function isLocalRead(request) {
  const origin = request.headers.origin
  const site = request.headers["sec-fetch-site"]
  return (!origin || origin === `http://${request.headers.host}`) && (!site || ["same-origin", "none"].includes(site))
}

async function readTranscript(request, response, feed) {
  if (!isLocalRead(request)) {
    send(response, 403, { error: "Open Coside locally to read a chat." })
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

async function readCalendar(request, response, feed) {
  if (!isLocalRead(request)) {
    send(response, 403, { error: "Open Coside locally to read chat activity." })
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

export function api(request, response, feed) {
  const route = request.url?.split("?")[0]
  if (!route?.startsWith("/api/")) return false

  if (!loopback.test(request.headers.host || "")) {
    send(response, 403, { error: "This feed is available on this Mac only." })
  } else if (request.method === "GET" && route === "/api/chats") {
    const ready = request.url?.endsWith("?refresh=1") ? feed.refresh() : feed.ready
    void ready.then(() => send(response, 200, feed.snapshot()))
  } else if (request.method === "GET" && route === "/api/transcript") {
    void readTranscript(request, response, feed)
  } else if (request.method === "GET" && route === "/api/calendar") {
    void readCalendar(request, response, feed)
  } else if (request.method === "GET" && route === "/api/health") {
    send(response, 200, { app: "Coside" })
  } else if (request.method === "POST" && route === "/api/claude") {
    void writeRequest(request, response, (value) => ({ count: feed.addClaude(value) }), "import")
  } else if (request.method === "PUT" && route === "/api/star") {
    void writeRequest(request, response, feed.setStarred, "mark")
  } else if (request.method === "PUT" && route === "/api/flag") {
    void writeRequest(request, response, feed.setFlagged, "mark")
  } else if (request.method === "PUT" && route === "/api/flag-note") {
    void writeRequest(request, response, feed.saveFlagNote, "note")
  } else {
    send(response, 404, { error: "Route not found." })
  }
  return true
}
