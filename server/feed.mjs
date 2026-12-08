import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createTodos } from "./todos.mjs"
import { importClaude } from "../src/lib/claude-import.mjs"
import { browserHistoryProblems, claudeBrowserChats, codexCalendar, codexChats, codexTranscript, createClaudeSources, dotChats } from "./sources.mjs"

export function createFeed({
  home = homedir(),
  codex = process.env.CODEX_HOME || join(home, ".codex"),
  claude = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
  desktop = join(home, "Library/Application Support/Claude"),
  storage = process.env.COSIDE_DATA_DIR || join(home, "Library/Application Support/Coside"),
  dotEnabled = process.env.COSIDE_ENABLE_DOT === "1",
} = {}) {
  const importsFile = join(storage, "claude-chats.json")
  const preferencesFile = join(storage, "preferences.sqlite")
  const todos = createTodos(storage)
  const claudeSources = createClaudeSources(claude, desktop, home)
  let codexFeed = { detail: "Reading local history", chats: [] }
  let dotFeed = { detail: "Reading local cache", chats: [] }
  let codeFeed = { detail: "Reading local history", chats: [] }
  let coworkLocal = []
  let browser = []
  let browserCheckedAt = 0
  let imports = []
  let refreshedAt = null
  let pending
  let importError = false
  let importsModified
  let coworkVm = false

  function merge(chatRows) {
    const byKey = new Map()
    for (const row of chatRows) {
      const key = `${row.kind}:${row.id}`
      const previous = byKey.get(key)
      // A source that only knows the session ID shouldn't replace a title from another source.
      const keepTitle = previous && row.untitled && !previous.untitled
      byKey.set(key, previous ? {
        ...row,
        ...(keepTitle && { title: previous.title, untitled: undefined }),
        project: row.project || previous.project,
        ...(previous.preview && !row.preview && { preview: previous.preview }),
        updatedAt: Math.max(row.updatedAt ?? 0, previous.updatedAt ?? 0) || null,
      } : row)
    }
    return [...byKey.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  }

  function loadImports() {
    let modified = null
    try {
      modified = statSync(importsFile).mtimeMs
    } catch {
      // No saved imports yet.
    }
    if (modified === importsModified) return
    importsModified = modified
    try {
      imports = modified === null ? [] : importClaude(JSON.parse(readFileSync(importsFile, "utf8")))
      importError = false
    } catch {
      importError = true
    }
  }

  function snapshot() {
    const cloud = merge([...browser, ...coworkLocal, ...imports])
    const chatCount = cloud.filter((item) => item.kind === "chat").length
    const coworkCount = cloud.filter((item) => item.kind === "cowork").length
    const { starred, flagged, notes } = readPreferences()
    return {
      refreshedAt,
      chats: merge([...codexFeed.chats, ...dotFeed.chats, ...codeFeed.chats, ...cloud]).map(({ untitled, ...chat }) => {
        const key = `${chat.kind}:${chat.id}`
        return {
          ...chat,
          ...(starred.has(key) && { starred: true }),
          ...(flagged.has(key) && { flagged: true }),
          ...(notes.has(key) && { flagNote: notes.get(key) }),
        }
      }),
      sources: [
        { name: "Codex", count: codexFeed.chats.length, detail: codexFeed.detail },
        ...(dotEnabled ? [{ name: "Dot", count: dotFeed.chats.length, detail: dotFeed.detail }] : []),
        { name: "Claude Code", count: codeFeed.chats.length, detail: codeFeed.detail },
        { name: "Claude Chat", count: chatCount, detail: importError ? "Saved import couldn’t be read" : browserHistoryProblems()[0] ?? "Export or browser history" },
        { name: "Cowork", count: coworkCount, detail: coworkCount ? "Desktop list, browsers or saved links" : "Add a Claude Cowork link" },
      ],
      coworkVm,
    }
  }

  function readPreferences() {
    const preferences = { starred: new Set(), flagged: new Set(), notes: new Map() }
    if (!existsSync(preferencesFile)) return preferences
    let db
    try {
      db = new DatabaseSync(preferencesFile, { readOnly: true })
      db.exec("PRAGMA busy_timeout=200")
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(({ name }) => name))
      for (const mark of ["starred", "flagged"]) {
        if (tables.has(`${mark}_chats`)) {
          preferences[mark] = new Set(db.prepare(`SELECT chat_key FROM ${mark}_chats`).all().map(({ chat_key }) => chat_key))
        }
      }
      if (tables.has("flag_notes")) {
        preferences.notes = new Map(db.prepare("SELECT chat_key, note FROM flag_notes").all().map(({ chat_key, note }) => [chat_key, note]))
      }
    } catch {
      // The chat feed stays available if the local preferences cannot be read.
    } finally {
      db?.close()
    }
    return preferences
  }

  function preferenceKey(value) {
    const { kind, id } = value ?? {}
    if (typeof kind !== "string" || typeof id !== "string") {
      throw new Error("Choose a chat to update.")
    }
    const sources = [codexFeed.chats, dotFeed.chats, codeFeed.chats, coworkLocal, browser, imports]
    if (!sources.some((rows) => rows.some((chat) => chat.kind === kind && chat.id === id))) {
      throw new Error("This chat is no longer in the feed.")
    }
    return `${kind}:${id}`
  }

  function writePreference(schema, write) {
    mkdirSync(storage, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(preferencesFile)
    try {
      db.exec("PRAGMA busy_timeout=1000")
      db.exec(schema)
      write(db)
    } finally {
      db.close()
    }
  }

  function setMark(value, mark) {
    const selected = value?.[mark]
    if (typeof selected !== "boolean") throw new Error("Choose a chat to update.")
    const key = preferenceKey(value)
    const table = `${mark}_chats`
    const sql = selected ? `INSERT OR IGNORE INTO ${table} VALUES (?)` : `DELETE FROM ${table} WHERE chat_key=?`
    writePreference(`CREATE TABLE IF NOT EXISTS ${table} (chat_key TEXT PRIMARY KEY)`, (db) => db.prepare(sql).run(key))
    return { [mark]: selected }
  }

  function saveFlagNote(value) {
    const flagNote = value?.flagNote
    if (typeof flagNote !== "string") throw new Error("Enter a note for this chat.")
    const key = preferenceKey(value)
    writePreference("CREATE TABLE IF NOT EXISTS flag_notes (chat_key TEXT PRIMARY KEY, note TEXT NOT NULL)", (db) => {
      if (flagNote === "") db.prepare("DELETE FROM flag_notes WHERE chat_key=?").run(key)
      else db.prepare("INSERT INTO flag_notes VALUES (?, ?) ON CONFLICT(chat_key) DO UPDATE SET note=excluded.note").run(key, flagNote)
    })
    return { flagNote }
  }

  function refresh() {
    pending ??= (async () => {
      try {
        codexFeed = await codexChats(codex)
      } catch {
        codexFeed = { ...codexFeed, detail: "Local history temporarily unavailable" }
      }
      if (dotEnabled) {
        try {
          dotFeed = dotChats(codex)
        } catch {
          dotFeed = { ...dotFeed, detail: "Local cache temporarily unavailable" }
        }
      }
      try {
        codeFeed = claudeSources.code()
      } catch {
        codeFeed = { ...codeFeed, detail: "Local history temporarily unavailable" }
      }
      try {
        const cowork = claudeSources.cowork()
        coworkLocal = cowork.chats
        coworkVm = cowork.vm
      } catch (error) {
        console.warn(`Coside: Cowork records couldn’t be read: ${error.message}`)
      }
      loadImports()
      if (Date.now() - browserCheckedAt > 60_000) {
        try {
          browser = merge([...browser, ...claudeBrowserChats(home)])
        } catch {
          // Local source updates continue if a Chrome profile is unavailable.
        }
        browserCheckedAt = Date.now()
      }
      refreshedAt = Date.now()
    })().finally(() => { pending = undefined })
    return pending
  }

  function addClaude(value) {
    const imported = importClaude(value)
    if (!imported.length) throw new Error("No valid Claude conversation links and dates were found.")
    // Another Coside process (the CLI or the Mac app's server) may have saved imports since.
    loadImports()
    const next = merge([...imports, ...imported])
    mkdirSync(storage, { recursive: true, mode: 0o700 })
    writeFileSync(`${importsFile}.tmp`, JSON.stringify(next), { mode: 0o600 })
    renameSync(`${importsFile}.tmp`, importsFile)
    imports = next
    importsModified = statSync(importsFile).mtimeMs
    importError = false
    return imported.length
  }

  function transcript(kind, id, cursor, limit) {
    if (kind === "codex" && codexFeed.chats.some((chat) => chat.id === id)) {
      return codexTranscript(codex, id, cursor, limit)
    }
    if (kind === "code" && codeFeed.chats.some((chat) => chat.id === id)) {
      return claudeSources.transcript(id, cursor, limit)
    }
    return null
  }

  async function calendar(start, end) {
    const [codexBlocks, claudeBlocks] = await Promise.all([
      codexCalendar(codex, codexFeed.chats, start, end, Date.now()),
      claudeSources.calendar(codeFeed.chats, start, end),
    ])
    return { blocks: [...codexBlocks, ...claudeBlocks] }
  }

  const timer = setInterval(() => refresh(), 5000)
  timer.unref()
  const ready = refresh()
  return {
    ready, refresh, snapshot, addClaude, transcript, calendar,
    readTodos: todos.read,
    updateTodo: (value) => {
      const key = preferenceKey({ kind: value?.kind, id: value?.chatId })
      const chat = snapshot().chats.find((row) => `${row.kind}:${row.id}` === key)
      return todos.update(chat, value)
    },
    setStarred: (value) => setMark(value, "starred"),
    setFlagged: (value) => setMark(value, "flagged"),
    saveFlagNote,
    close: () => clearInterval(timer),
  }
}
