import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

export function createTodos(storage, {
  url = process.env.COSIDE_COOP_URL,
  inbox = process.env.COSIDE_COOP_INBOX,
  webUrl = process.env.COSIDE_COOP_WEB_URL,
} = {}) {
  const endpoint = url && URL.parse(url)
  const web = webUrl && URL.parse(webUrl)
  const linkOrigin = web?.protocol === "https:" && !web.username && !web.password &&
    web.pathname === "/" && !web.search && !web.hash ? web.origin : endpoint
  const paired = endpoint?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(endpoint.hostname) &&
    endpoint.pathname === "/" && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash && Boolean(inbox)
  const path = join(storage, "todos.sqlite")
  let remote = []
  let version = 0
  let writes = Promise.resolve()

  function withLocal(operation) {
    mkdirSync(storage, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(path)
    try {
      db.exec(`PRAGMA busy_timeout=1000;
        CREATE TABLE IF NOT EXISTS todos (
          id TEXT PRIMARY KEY, chatKey TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0
        )`)
      return operation(db)
    } finally {
      db.close()
    }
  }

  function local() {
    return existsSync(path) ? withLocal((db) => db.prepare("SELECT * FROM todos ORDER BY rowid").all()
      .map((row) => ({ ...row, done: Boolean(row.done) }))) : []
  }

  async function request(input) {
    const response = await fetch(new URL("/api/coside/todos", endpoint), {
      method: input ? "PUT" : "GET",
      headers: { "Content-Type": "application/json", "X-Coop-Client": "1", "X-Coop-Inbox": inbox },
      ...(input && { body: JSON.stringify(input) }),
      redirect: "error",
      signal: AbortSignal.timeout(2200),
    }).catch(() => null)
    if (!response) throw new Error("Coside couldn’t reach Coop. Try again when it’s running.")
    if (response.status === 404) throw new Error("Coside couldn’t find the Coop inbox or todo API.")
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || "Coop couldn’t save the todo.")
    return result.todos.map(({ itemId, ...todo }) => ({
      ...todo, coopHref: new URL(`/inboxes/${encodeURIComponent(inbox)}/items/${encodeURIComponent(itemId)}`, linkOrigin).href,
    }))
  }

  async function read() {
    let todoError
    if (paired) {
      try {
        const started = version
        const result = await request()
        if (started === version) remote = result
      } catch (error) {
        todoError = error.message
      }
    } else if (url || inbox) {
      todoError = "Set both a localhost Coop URL and a Coop inbox to sync todos."
    }
    return { todos: [...local(), ...remote], todoError }
  }

  function update(chat, input) {
    const { id, text, done, deleted } = input
    if (typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
      Number(typeof text === "string") + Number(typeof done === "boolean") + Number(deleted === true) !== 1 ||
      (text !== undefined && (typeof text !== "string" || !text.trim() || text.length > 250))) throw new Error("Choose a valid todo to update.")

    const key = `${chat.kind}:${chat.id}`
    const apply = async () => {
      const rows = local()
      const existing = rows.find((row) => row.id === id)
      if (existing && existing.chatKey !== key) throw new Error("This todo belongs to a different chat.")
      if (paired && !existing) {
        remote = await request({ chat: { key, title: chat.title.slice(0, 250), href: chat.href }, id, text, done, deleted })
        version++
      } else {
        withLocal((db) => {
          if (deleted) db.prepare("DELETE FROM todos WHERE chatKey=? AND id=?").run(key, id)
          else if (done !== undefined) db.prepare("UPDATE todos SET done=? WHERE chatKey=? AND id=?").run(Number(done), key, id)
          else db.prepare(`INSERT INTO todos(id, chatKey, text) VALUES (?,?,?)
            ON CONFLICT(id) DO UPDATE SET text=excluded.text WHERE todos.chatKey=excluded.chatKey`).run(id, key, text.trim())
        })
      }
      return { todos: [...local(), ...remote].filter((row) => row.chatKey === key) }
    }
    const saved = writes.then(apply)
    writes = saved.catch(() => {})
    return saved
  }

  return { read, update }
}
