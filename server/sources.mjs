import { execFile } from "node:child_process"
import {
  chmodSync, closeSync, copyFileSync, existsSync, globSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { promisify } from "node:util"
import { assistantText, claudeLink, replyPreview, shortText, timestamp, uuid } from "../src/lib/claude-import.mjs"

import { claudeEntries, codexEntry, codexItemTypes, codexRolloutEntries, emptyTranscript, fileTranscript } from "./transcripts.mjs"
import { overlaps, readCalendarFile } from "./calendar.mjs"

const run = promisify(execFile)
const claudeDesktopResume = (id) => `claude://resume?session=${id}`
const dotId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}~[a-f0-9]{32}$/i
const dotProfileKey = "cloud-aeon-profiles-v1:"
const dotActivityKey = "aeon-last-activity-v1:"

function readDatabase(path, read) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec("PRAGMA busy_timeout=150")
    return read(db)
  } finally {
    db.close()
  }
}

function query(path, sql, ...parameters) {
  return readDatabase(path, (db) => db.prepare(sql).all(...parameters))
}

function newestDb(directory, stem) {
  return globSync(`${stem}_*.sqlite`, { cwd: directory })
    .filter((name) => /^\w+_\d+\.sqlite$/.test(name))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0]
}

function json(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

function safeJson(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

export function projectName(path, home) {
  if (typeof path !== "string" || !path || normalize(path) === home) return ""
  return shortText(basename(path.split("/.claude/worktrees/")[0]), 100)
}

function codexProject(cwd, roots) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return ""
  const directory = resolve(cwd)
  const root = roots.find(({ path }) => directory === path || directory.startsWith(path.endsWith(sep) ? path : path + sep))
  for (let path = directory; path !== root?.path && path !== dirname(path); path = dirname(path)) {
    if (existsSync(join(path, ".git"))) return basename(path)
  }
  return root?.name ?? ""
}

async function codexWriterLocks(directory) {
  if (process.platform !== "darwin" || !existsSync(directory)) return null

  let output
  try {
    output = (await run("/usr/sbin/lsof", ["-Fn", "+d", directory], { timeout: 1500 })).stdout
  } catch (error) {
    if (error.code !== 1 || error.stderr) return null
    output = error.stdout ?? ""
  }
  return new Set(output.split("\n").filter((name) => name.startsWith("n")).map((name) => basename(name, ".lock")))
}

function codexPreviews(path, chats, activeTurns) {
  readDatabase(path, (db) => {
    const fields = new Set(db.prepare("PRAGMA table_info(thread_items)").all().map(({ name }) => name))
    const clocks = ["created_at_ms", "started_at_ms", "completed_at_ms"].filter((field) => fields.has(field))
      .map((field) => `COALESCE(${field}, 0)`)
    const eventClock = clocks.length === 1 ? clocks[0] : `max(${clocks.join(", ")})`
    const latestActivity = clocks.length ? db.prepare(`SELECT max(${eventClock}) AS at
      FROM thread_items WHERE thread_id=? AND turn_id=?`) : null
    const latestReply = db.prepare(`
      SELECT substr(json_extract(item_json, '$.text'), 1, 1200) AS text, rollout_ordinal AS ordinal
      FROM thread_items
      WHERE thread_id=? AND item_type='agentMessage' AND trim(json_extract(item_json, '$.text')) <> ''
        AND ltrim(json_extract(item_json, '$.text'), char(9, 10, 13, 32)) NOT LIKE '<heartbeat>%'
      ORDER BY rollout_ordinal DESC LIMIT 1
    `)
    const latestSummary = db.prepare(`
      SELECT substr((SELECT group_concat(value, ' ') FROM json_each(thread_items.item_json, '$.summary')
        WHERE type='text' AND trim(value) <> ''), 1, 1200) AS text
      FROM thread_items
      WHERE thread_id=? AND turn_id=? AND rollout_ordinal>? AND item_type='reasoning'
        AND json_array_length(item_json, '$.summary') > 0
      ORDER BY rollout_ordinal DESC LIMIT 1
    `)
    for (const chat of chats) {
      const reply = latestReply.get(chat.id)
      const turn = chat.state === "running" ? activeTurns.get(chat.id) : null
      const summary = turn
        ? latestSummary.get(chat.id, turn, reply?.ordinal ?? -1)
        : null
      const at = turn ? timestamp(latestActivity?.get(chat.id, turn)?.at) : null
      if (at && at > (chat.updatedAt ?? 0)) chat.activityAt = at
      const preview = replyPreview(summary?.text) || replyPreview(reply?.text)
      if (preview) chat.preview = preview
    }
  })
}

function scheduledCodexThreads(directory) {
  return new Set(fileRows(join(directory, "automations"), "*/automation.toml", (path) => {
    // Codex writes these top-level fields after the prompt.
    const config = readFileSync(path, "utf8")
    const status = [...config.matchAll(/^status[ \t]*=[ \t]*"([A-Z_]+)"/gm)].at(-1)
    if (status?.[1] !== "ACTIVE") return []
    const thread = config.slice(status.index + status[0].length)
      .match(/^target_thread_id[ \t]*=[ \t]*"([a-f0-9-]+)"/im)?.[1]
    return uuid.test(thread) ? [thread] : []
  }))
}

export async function codexChats(directory) {
  const database = newestDb(directory, "state")
  if (!database) return { chats: [], detail: "Local history unavailable" }

  const dbPath = join(directory, database)
  const fields = new Set(query(dbPath, "PRAGMA table_info(threads)").map(({ name }) => name))
  const tables = new Set(query(dbPath, "SELECT name FROM sqlite_master WHERE type='table'").map(({ name }) => name))
  const roots = tables.has("project_roots") && tables.has("projects")
    ? query(dbPath, "SELECT path, name FROM project_roots JOIN projects ON projects.id=project_roots.project_id")
      .filter(({ path }) => typeof path === "string" && isAbsolute(path))
      .map(({ path, name }) => ({ path: resolve(path), name }))
    : []
  roots.sort((a, b) => b.path.length - a.path.length)

  const title = fields.has("name") ? "COALESCE(NULLIF(name, ''), title)" : "title"
  const updated = fields.has("updated_at_ms") ? "COALESCE(updated_at_ms, updated_at * 1000)" : "updated_at * 1000"
  // Reopening a thread can update its metadata without changing its conversation recency.
  const recency = fields.has("recency_at_ms") ? `COALESCE(NULLIF(recency_at_ms, 0), ${updated})` : updated
  const threadSource = fields.has("thread_source") ? "thread_source" : "NULL"
  const assignedProject = fields.has("project_id") && tables.has("projects")
    ? "(SELECT name FROM projects WHERE id=threads.project_id)"
    : "NULL"
  const unread = tables.has("thread_read_receipts") ? `EXISTS (SELECT 1 FROM thread_read_receipts
    WHERE thread_id=threads.id AND first_unread_turn <> '')` : "0"
  const rows = query(dbPath, `SELECT id, cwd, ${title} AS title, ${recency} AS updatedAt, ${updated} AS metadataAt, ${unread} AS unread,
    ${assignedProject} AS assignedProject, ${threadSource} AS threadSource, source
    FROM threads
    WHERE archived=0 AND COALESCE(${title}, '') <> '' AND source NOT LIKE '%subagent%'
      AND COALESCE(${threadSource}, '') <> 'subagent'
    ORDER BY updatedAt DESC`)

  const history = newestDb(directory, "thread_history")
  let activeTurns = new Map()
  if (history) {
    try {
      activeTurns = new Map(query(join(directory, history), `
        SELECT thread_id, turn_id FROM thread_turns current WHERE status='inProgress'
        AND NOT EXISTS (SELECT 1 FROM thread_turns newer
          WHERE newer.thread_id=current.thread_id AND newer.rollout_ordinal>current.rollout_ordinal)
      `).map(({ thread_id, turn_id }) => [thread_id, turn_id]))
    } catch {
      // Older Codex installs can still supply the chat list.
    }
  }
  const locks = rows.some(({ id }) => activeTurns.has(id))
    ? await codexWriterLocks(join(directory, "thread-writer-locks"))
    : null

  const scheduled = scheduledCodexThreads(directory)
  const chats = rows.filter(({ id }) => uuid.test(id)).map((row) => {
    const running = activeTurns.has(row.id) && (locks?.has(row.id) ?? Date.now() - row.metadataAt < 90_000)
    return {
      id: row.id, provider: "codex", kind: "codex",
      title: shortText(row.title) || "Untitled chat",
      project: shortText(row.assignedProject || codexProject(row.cwd, roots), 100),
      updatedAt: timestamp(row.updatedAt),
      state: running ? "running" : history ? "idle" : "unknown",
      unread: Boolean(row.unread),
      scheduled: row.threadSource === "automation" || scheduled.has(row.id),
      ...(row.source === "exec" && { headless: true }),
      href: `codex://threads/${row.id}`,
    }
  })
  if (history) {
    try {
      codexPreviews(join(directory, history), chats, activeTurns)
    } catch {
      // The chat list is still available on older indexes without projected items.
    }
  }
  return { chats, detail: "Refreshes every 5 seconds" }
}

export function codexTranscript(directory, id, cursor, limit) {
  const history = newestDb(directory, "thread_history")
  if (history && cursor?.source !== "file") {
    let rows
    try {
      rows = readDatabase(join(directory, history), (db) => {
        const fields = db.prepare("PRAGMA table_info(thread_items)").all()
        const at = fields.some(({ name }) => name === "created_at_ms") ? "created_at_ms" : "NULL"
        return db.prepare(`
          SELECT rollout_ordinal AS ordinal, item_type AS type, item_json AS item, ${at} AS at
          FROM thread_items WHERE thread_id=? AND rollout_ordinal<?
            AND item_type IN (${codexItemTypes.map(() => "?").join(", ")})
          ORDER BY rollout_ordinal DESC LIMIT ?
        `).all(id, cursor?.offset ?? Number.MAX_SAFE_INTEGER, ...codexItemTypes, limit + 1)
      })
    } catch {
      // Older Codex versions may only have a rollout file.
    }
    if (rows?.length || cursor) {
      const page = rows?.slice(0, limit) ?? []
      return {
        events: page.reverse().flatMap(({ ordinal, type, item, at }) => {
          const event = codexEntry(type, safeJson(item), `index:${ordinal}`, at)
          return event ? [event] : []
        }),
        nextBefore: rows?.length > limit ? `index:${page[0].ordinal}` : null,
      }
    }
  }
  if (cursor?.source === "index") return emptyTranscript()
  const state = newestDb(directory, "state")
  if (!state) return emptyTranscript()
  const path = readDatabase(join(directory, state), (db) => {
    if (!db.prepare("PRAGMA table_info(threads)").all().some(({ name }) => name === "rollout_path")) return null
    return db.prepare("SELECT rollout_path FROM threads WHERE id=?").get(id)?.rollout_path
  })
  return typeof path === "string" && isAbsolute(path) && basename(path).endsWith(`-${id}.jsonl`) && existsSync(path)
    ? fileTranscript(path, cursor?.offset, limit, codexRolloutEntries)
    : emptyTranscript()
}

export async function codexCalendar(directory, chats, start, end, now) {
  const database = newestDb(directory, "state")
  if (!database) return []
  const records = readDatabase(join(directory, database), (db) => {
    const fields = new Set(db.prepare("PRAGMA table_info(threads)").all().map(({ name }) => name))
    const createdSeconds = fields.has("created_at") ? "created_at * 1000" : "NULL"
    const created = fields.has("created_at_ms") ? `COALESCE(created_at_ms, ${createdSeconds})` : createdSeconds
    const model = fields.has("model") ? "model" : "NULL"
    const path = fields.has("rollout_path") ? "rollout_path" : "NULL"
    return new Map(db.prepare(`SELECT id, ${created} AS created, ${model} AS model, ${path} AS path FROM threads WHERE archived=0`)
      .all().map((row) => [row.id, row]))
  })
  const candidates = chats.filter((chat) => {
    const row = records.get(chat.id)
    return row && (timestamp(row.created) ?? 0) < end && (chat.state === "running" || !chat.updatedAt || chat.updatedAt >= start)
  })

  const history = newestDb(directory, "thread_history")
  const indexed = new Map()
  if (history) {
    try {
      readDatabase(join(directory, history), (db) => {
        const turns = db.prepare("SELECT turn_id, started_at, completed_at, duration_ms, status FROM thread_turns WHERE thread_id=?")
        const messages = db.prepare(`SELECT turn_id, created_at_ms FROM thread_items
          WHERE thread_id=? AND item_type='userMessage' AND created_at_ms>=? AND created_at_ms<?`)
        for (const chat of candidates) {
          const rows = turns.all(chat.id)
          if (!rows.some((row) => row.started_at || row.completed_at)) continue
          const prompts = new Map()
          for (const { turn_id, created_at_ms } of messages.all(chat.id, start, end)) {
            if (!prompts.has(turn_id)) prompts.set(turn_id, [])
            prompts.get(turn_id).push(created_at_ms)
          }
          const blocks = []
          for (const row of rows) {
            const from = timestamp(row.started_at * 1000) ?? timestamp(row.completed_at * 1000)
            if (from === null) continue
            const running = chat.state === "running" && row.status === "inProgress"
            const to = timestamp(row.completed_at * 1000) ?? (running ? now : from + (row.duration_ms ?? 0))
            blocks.push({ id: row.turn_id, start: from, end: Math.max(from, to), prompts: prompts.get(row.turn_id) ?? [] })
          }
          indexed.set(chat.id, blocks)
        }
      })
    } catch {
      // Older history indexes fall back to the local rollout.
    }
  }

  const activity = []
  for (const chat of candidates) {
    const row = records.get(chat.id)
    const created = timestamp(row.created) ?? 0
    const validPath = typeof row.path === "string" && isAbsolute(row.path) && basename(row.path).endsWith(`-${chat.id}.jsonl`)
    const blocks = indexed.get(chat.id) ?? (validPath ? await readCalendarFile(row.path, "codex") : [])
    for (const [index, block] of blocks.entries()) {
      // Forked chats include their parent's earlier turns.
      if (block.end < created || !overlaps(block, start, end)) continue
      activity.push({ ...block, start: Math.max(created, block.start), id: `${chat.id}:${block.id ?? index}`, chatId: chat.id,
        kind: "codex", model: block.model || shortText(row.model, 100) })
    }
  }
  return activity
}

export function dotChats(directory) {
  const path = join(directory, ".codex-global-state.sqlite")
  if (!existsSync(path)) return { chats: [], detail: "No cached Dot chats" }

  const byId = new Map()
  const deleted = new Set()
  // Read the profile cache after the sidebar and primary snapshots so it wins ties on the title.
  const rows = query(path, `SELECT key, value FROM settings
    WHERE key IN ('cloud-aeon-sidebar-cache-v1', 'primary-aeon-selection-v1') OR key LIKE ? OR key LIKE ?
    ORDER BY key DESC`, `${dotProfileKey}%`, `${dotActivityKey}%`)
  const activityByThread = new Map()
  for (const { key, value } of rows) {
    if (!key.startsWith(dotActivityKey)) continue
    const threadId = key.slice(dotActivityKey.length)
    activityByThread.set(threadId, Math.max(activityByThread.get(threadId) ?? 0, timestamp(safeJson(value)) ?? 0))
  }
  for (const { key, value } of rows) {
    const cache = safeJson(value)
    if (!cache || typeof cache !== "object") continue
    const scoped = key.startsWith(dotProfileKey)
    const accountId = scoped ? safeJson(key.slice(dotProfileKey.length))?.[0] : cache.accountId
    if (typeof accountId !== "string" || !uuid.test(accountId)) continue

    const snapshotAt = timestamp(cache.refreshStartedAtMs) ?? 0
    const profiles = Object.values(cache.profilesByThreadId ?? {})
    const { selection, profile } = cache.response ?? {}
    if (selection?.available === true && selection.aeon_id === profile?.id) profiles.push(profile)
    if (scoped) {
      for (const [id, entry] of Object.entries(cache)) {
        if (!dotId.test(id) || !id.startsWith(`${accountId}~`)) continue
        if (entry?.status === "deleted") deleted.add(id)
        if (entry?.status === "available" && entry.profile?.id === id) profiles.push(entry.profile)
      }
    }

    for (const profile of profiles) {
      const id = profile?.id
      if (typeof id !== "string" || !dotId.test(id) || !id.startsWith(`${accountId}~`)
        || ["deleted", "deleting"].includes(profile.status)) continue

      const profileAt = timestamp(profile.updated_at) ?? timestamp(profile.created_at) ?? 0
      const message = profile.messaging_room_preview?.message_preview
      const messageAt = timestamp(message?.latest_item_timestamp) ?? 0
      const previous = byId.get(id)
      const title = shortText(profile.display_name)
      const useTitle = title && profileAt >= (previous?.titleAt ?? 0)
      const text = replyPreview(message?.preview)
      const observedAt = Math.max(messageAt, snapshotAt)
      const preview = previous?.preview
      const usePreview = text && (!preview || messageAt > preview.at
        || (messageAt === preview.at && observedAt >= preview.observedAt))
      byId.set(id, {
        title: useTitle ? title : previous?.title,
        titleAt: useTitle ? profileAt : previous?.titleAt ?? 0,
        preview: usePreview ? { text, at: messageAt, observedAt } : preview,
        activityAt: Math.max(activityByThread.get(profile.active_root_thread_id) ?? 0, previous?.activityAt ?? 0),
        updatedAt: Math.max(profileAt, messageAt, previous?.updatedAt ?? 0),
      })
    }
  }
  const chats = [...byId].filter(([id]) => !deleted.has(id))
    .map(([id, { title, updatedAt, preview, activityAt }]) => ({
      id, provider: "chatgpt", kind: "dot", origin: ADAPTERS.dot,
      title: title || "Dot chat", project: "", updatedAt: updatedAt || null,
      state: "unknown", href: `https://chatgpt.com/dots/${id}`,
      ...(activityAt && { activityAt }),
      ...(preview && preview.observedAt >= activityAt && { preview: preview.text, previewAt: preview.at || null }),
    }))
  return { chats, detail: chats.length ? "ChatGPT Desktop cache" : "No cached Dot chats" }
}

function fileReader() {
  const cache = new Map()
  return (path, info, read) => {
    const key = `${info.size}:${info.mtimeMs}`
    const previous = cache.get(path)
    if (previous?.key === key) return previous.value

    const value = read()
    cache.set(path, { key, value })
    return value
  }
}

function readBytes(fd, start, length) {
  const buffer = Buffer.alloc(length)
  const count = readSync(fd, buffer, 0, length, start)
  return buffer.toString("utf8", 0, count)
}

function codeTranscript(path, size) {
  const fd = openSync(path, "r")
  try {
    const head = readBytes(fd, 0, Math.min(size, 96 * 1024))
    const tailStart = Math.max(0, size - 1024 * 1024)
    const tail = tailStart ? readBytes(fd, tailStart, size - tailStart).replace(/^[^\n]*\n/, "") : readBytes(fd, 0, size)
    const headEvents = head.split("\n").map(safeJson).filter(Boolean)
    const tailEvents = tail.split("\n").map(safeJson).filter(Boolean).reverse()
    const user = headEvents.find((event) => event.type === "user" && !event.isMeta && !event.toolUseResult
      && (typeof event.message?.content === "string" || event.message?.content?.[0]?.type === "text"))
    const content = user?.message?.content
    const prompt = typeof content === "string" ? content : content?.[0]?.text
    const firstPrompt = typeof prompt === "string" && !prompt.trimStart().startsWith("<") ? shortText(prompt, 90) : ""
    const customTitle = tailEvents.find((event) => event.type === "custom-title")?.customTitle
    const aiTitle = tailEvents.find((event) => event.type === "ai-title")?.aiTitle
    const lastResponse = tailEvents.find((event) => event.type === "assistant" && event.message?.stop_reason)
    const lastTurn = tailEvents.find((event) => event.type === "user" && !event.isMeta && !event.toolUseResult)
    const terminal = ["end_turn", "stop_sequence", "max_tokens", "refusal"].includes(lastResponse?.message?.stop_reason)
      && timestamp(lastResponse?.timestamp) >= timestamp(lastTurn?.timestamp)
    let preview = ""
    for (const event of tailEvents) {
      if (event.type !== "assistant" || event.isSidechain) continue
      preview = assistantText(event.message)
      if (preview) break
    }
    return {
      title: shortText(customTitle || aiTitle) || firstPrompt,
      cwd: user?.cwd ?? headEvents.find((event) => event?.cwd)?.cwd,
      terminal,
      preview,
      interactive: Boolean(user || lastTurn),
    }
  } finally {
    closeSync(fd)
  }
}

const skipped = new Map()

// Files that fail to parse, keyed by path. Each one is logged once per change.
export function skippedFiles() {
  return [...skipped.keys()]
}

function fileRows(directory, pattern, read) {
  return globSync(pattern, { cwd: directory }).flatMap((name) => {
    const path = join(directory, name)
    let info
    try {
      info = statSync(path)
      const rows = read(path, info) ?? []
      skipped.delete(path)
      return rows
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return []
      if (!(error instanceof SyntaxError)) throw error
      const key = `${info?.size}:${info?.mtimeMs}`
      if (skipped.get(path) !== key) console.warn(`Coside: skipped ${path}: ${error.message}`)
      skipped.set(path, key)
      return []
    }
  })
}

export function createClaudeSources(directory, desktop, home) {
  const cached = fileReader()
  let transcriptPaths = new Map()

  function code() {
    const live = new Map(fileRows(join(directory, "sessions"), "*.json", (path) => {
      const session = json(path)
      if (!uuid.test(session.sessionId) || !Number.isInteger(session.pid) || session.pid < 2) return
      try {
        process.kill(session.pid, 0)
        return [[session.sessionId, session]]
      } catch {
        return []
      }
    }))
    const records = new Map()
    for (const meta of fileRows(join(desktop, "claude-code-sessions"), "*/*/local_*.json",
      (path, info) => cached(path, info, () => json(path)))) {
      if (uuid.test(meta.cliSessionId)) records.set(meta.cliSessionId, meta)
    }

    const paths = new Map()
    const transcripts = new Map(fileRows(join(directory, "projects"), "*/*.jsonl", (path, info) => {
      const id = basename(path, ".jsonl")
      if (!uuid.test(id)) return
      const transcript = cached(path, info, () => codeTranscript(path, info.size))
      paths.set(id, path)
      return [[id, { ...transcript, updatedAt: info.mtimeMs }]]
    }))

    const chats = [...new Set([...records.keys(), ...transcripts.keys(), ...live.keys()])].flatMap((id) => {
      const meta = records.get(id)
      const transcript = transcripts.get(id)
      const session = live.get(id)
      if (meta?.isArchived || (!meta && !session && !transcript?.interactive)) return []
      if (meta && !meta.completedTurns && !meta.title && !session && !transcript?.interactive) return []

      const updatedAt = Math.max(timestamp(meta?.lastActivityAt) ?? 0, transcript?.updatedAt ?? 0, timestamp(session?.startedAt) ?? 0)
      const recent = Date.now() - updatedAt < 90_000
      let state = "idle"
      if (session?.status === "working" || session?.status === "running") state = "running"
      else if (session?.status === "waiting" || (recent && meta?.interruptedAwaitingPerson)) state = "waiting"
      else if (recent && (session || meta) && transcript?.interactive && !transcript.terminal) state = "running"

      return [{
        id, provider: "claude", kind: "code", origin: ADAPTERS.claudeCode,
        title: shortText(meta?.title || session?.name || transcript?.title) || "Untitled session",
        project: projectName(meta?.originCwd || meta?.cwd || session?.cwd || transcript?.cwd, home),
        updatedAt: timestamp(updatedAt),
        state,
        ...(transcript?.preview && { preview: transcript.preview }),
        href: claudeDesktopResume(id),
      }]
    })
    transcriptPaths = paths
    return { chats, detail: existsSync(directory) || existsSync(desktop) ? "Refreshes every 5 seconds" : "Local history unavailable" }
  }

  const sessions = join(desktop, "local-agent-mode-sessions")

  // Older desktop builds: <deployment>/<org>/local_<uuid>.json beside a local_<uuid>/audit.jsonl folder.
  function coworkLocal() {
    return fileRows(sessions, "*/*/local_*.json", (path, info) => cached(path, info, () => {
      const meta = json(path)
      if (meta.isArchived || meta.archived) return []
      const id = meta.remoteSessionId || meta.sessionId || basename(path, ".json")
      // Older local-only Cowork sessions have no public URL that can reopen them.
      if (typeof id !== "string" || !id.startsWith("session_")) return []
      const link = claudeLink(`https://claude.ai/cowork/${id}`)
      if (!link) return []
      const title = shortText(meta.title || meta.name)
      return [{
        ...link, provider: "claude", origin: ADAPTERS.coworkLocal,
        title: title || "Cowork session", ...(!title && { untitled: true }),
        project: projectName(meta.cwd, home),
        updatedAt: timestamp(meta.lastActivityAt ?? meta.updatedAt ?? meta.createdAt) ?? info.mtimeMs,
        state: "unknown",
      }]
    }))
  }

  // Newer desktop builds keep Cowork history inside the VM, but still list the cloud sessions
  // and their connected folders here. The list has no titles or dates.
  function coworkSpaces() {
    return fileRows(sessions, "*/*/remote-session-spaces.json", (path, info) => cached(path, info, () => {
      const entries = json(path)?.entries
      if (!Array.isArray(entries)) throw new SyntaxError("No entries list")
      return entries.flatMap((entry) => {
        const link = typeof entry?.sessionId === "string" && entry.sessionId.startsWith("session_")
          ? claudeLink(`https://claude.ai/cowork/${entry.sessionId}`) : null
        if (!link) return []
        const folders = (Array.isArray(entry.folders) ? entry.folders : []).filter((folder) => typeof folder === "string")
        // Prefer a visible project folder over tool folders such as ~/.codex/sessions.
        folders.sort((a, b) => Number(a.includes("/.")) - Number(b.includes("/.")))
        return [{
          ...link, provider: "claude", origin: ADAPTERS.coworkSpaces,
          title: "Cowork session", untitled: true,
          project: projectName(folders[0], home),
          updatedAt: null, state: "unknown",
        }]
      })
    }))
  }

  function cowork() {
    const vm = existsSync(join(desktop, "vm_bundles/claudevm.bundle/sessiondata.img"))
    if (vm && !loggedVm) {
      loggedVm = true
      console.warn("Coside: Cowork history is inside the Claude Desktop VM image (sessiondata.img). It isn’t read.")
    }
    return { chats: [...coworkSpaces(), ...coworkLocal()], vm }
  }
  let loggedVm = false
  function transcript(id, cursor, limit) {
    const path = transcriptPaths.get(id)
    return path && existsSync(path) ? fileTranscript(path, cursor?.offset, limit, claudeEntries) : emptyTranscript()
  }
  async function calendar(chats, start, end) {
    const activity = []
    for (const chat of chats) {
      const path = transcriptPaths.get(chat.id)
      if (!path || (chat.updatedAt && chat.updatedAt < start)) continue
      const blocks = await readCalendarFile(path, "code")
      for (const [index, block] of blocks.entries()) {
        if (overlaps(block, start, end)) activity.push({ ...block, kind: "code", chatId: chat.id, id: `${chat.id}:${index}` })
      }
    }
    return activity
  }
  return { code, cowork, transcript, calendar }
}

export const ADAPTERS = {
  dot: "dot-cache@1",
  claudeCode: "claude-code@1",
  coworkLocal: "cowork-local@1",
  coworkSpaces: "cowork-spaces@1",
  browserHistory: "browser-history@2",
}

export const browsers = {
  Chrome: "Google/Chrome",
  Brave: "BraveSoftware/Brave-Browser",
  Edge: "Microsoft Edge",
}

const browserProblems = new Map()

// Why each browser history couldn't be read, for the Sources panel.
export function browserHistoryProblems() {
  return [...browserProblems.values()]
}

// A running browser holds an exclusive lock on its history, so Coside reads a private copy.
function historyCopy(path) {
  const directory = mkdtempSync(join(tmpdir(), "coside-history-"))
  chmodSync(directory, 0o700)
  const copy = join(directory, "History")
  try {
    copyFileSync(path, copy)
    return query(copy, `SELECT url AS href, title,
      (last_visit_time - 11644473600000000) / 1000 AS updatedAt FROM urls
      WHERE url LIKE 'https://claude.ai/chat/%' OR url LIKE 'https://claude.ai/cowork/%'`)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// Chrome, Brave and Edge share Chromium's history schema.
export function claudeBrowserChats(home) {
  const chats = []
  for (const [name, folder] of Object.entries(browsers)) {
    const root = join(home, "Library/Application Support", folder)
    for (const path of globSync("{Default,Profile *}/History", { cwd: root })) {
      const key = `${name}/${path}`
      try {
        const rows = historyCopy(join(root, path))
        browserProblems.delete(key)
        for (const row of rows) {
          const link = claudeLink(row.href)
          if (!link) continue
          const title = shortText(row.title?.replace(/\s+[|–—-]\s+Claude$/, ""))
          const generic = !title || /^Claude$/i.test(title)
          chats.push({
            ...link, provider: "claude", origin: ADAPTERS.browserHistory,
            title: generic ? (link.kind === "cowork" ? "Cowork session" : "Untitled chat") : title,
            ...(generic && { untitled: true }),
            project: "", updatedAt: timestamp(row.updatedAt), state: "unknown",
          })
        }
      } catch (error) {
        const blocked = error.code === "EPERM" || error.code === "EACCES"
        const problem = blocked ? `${name} history needs Full Disk Access` : `${name} history couldn’t be read`
        if (browserProblems.get(key) !== problem) console.warn(`Coside: ${problem} (${path}): ${error.code ?? error.message}`)
        browserProblems.set(key, problem)
      }
    }
  }
  return chats
}
