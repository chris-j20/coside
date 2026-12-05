import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { crc32, deflateRawSync } from "node:zlib"
import { createFeed } from "../server/feed.mjs"
import { readExport } from "../server/ingest.mjs"
import { skippedFiles } from "../server/sources.mjs"

const spaced = "session_01AbCdEfGhIjKlMnOpQrStUv"
const titled = "session_01ZyXwVuTsRqPoNmLkJiHgFe"
const chatId = "77777777-7777-4777-8777-777777777777"

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

// A minimal zip with one deflated entry, laid out like Claude's export.
function zip(name, text) {
  const data = Buffer.from(text)
  const body = deflateRawSync(data)
  const fileName = Buffer.from(name)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(crc32(data), 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(fileName.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(crc32(data), 16)
  central.writeUInt32LE(body.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(fileName.length, 28)
  central.writeUInt32LE(0, 42)
  const directoryAt = local.length + fileName.length + body.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + fileName.length, 12)
  end.writeUInt32LE(directoryAt, 16)
  return Buffer.concat([local, fileName, body, central, fileName, end])
}

test("Cowork sessions come from the desktop list, keep real titles, and export zips re-import cleanly", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "coside-cowork-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const desktop = join(home, "desktop")
  const storage = join(home, "coside")
  const sessions = join(desktop, "local-agent-mode-sessions", "deployment", "org")
  const date = Date.parse("2026-11-30T09:00:00Z")

  write(join(sessions, "remote-session-spaces.json"), JSON.stringify({ entries: [
    { sessionId: spaced, folders: [join(home, ".codex", "sessions"), join(home, "Repositories", "Acme Co")] },
    { sessionId: titled, folders: [] },
    { sessionId: "not-a-session", folders: [] },
  ] }))
  write(join(desktop, "local-agent-mode-sessions", "other", "org", "remote-session-spaces.json"), "{ broken")
  write(join(desktop, "vm_bundles", "claudevm.bundle", "sessiondata.img"), "")

  const brave = join(home, "Library/Application Support/BraveSoftware/Brave-Browser/Default")
  mkdirSync(brave, { recursive: true })
  const history = new DatabaseSync(join(brave, "History"))
  history.exec("CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER)")
  history.prepare("INSERT INTO urls VALUES (?, ?, ?)").run(`https://claude.ai/cowork/${spaced}`,
    "Sprint review prep - Claude", (date + 11644473600000) * 1000)
  history.close()

  const warn = t.mock.method(console, "warn", () => {})
  const feed = createFeed({ home, claude: join(home, ".claude"), codex: join(home, ".codex"), desktop, storage })
  t.after(feed.close)
  await feed.ready

  let { chats, sources, coworkVm } = feed.snapshot()
  assert.equal(coworkVm, true)
  assert.deepEqual(chats.map(({ id, title, project, updatedAt, origin }) => ({ id, title, project, updatedAt, origin })), [
    { id: spaced, title: "Sprint review prep", project: "Acme Co", updatedAt: date, origin: "cowork-spaces@1" },
    { id: titled, title: "Cowork session", project: "", updatedAt: null, origin: "cowork-spaces@1" },
  ])
  assert.equal(chats[0].href, `https://claude.ai/cowork/${spaced}`)
  assert.equal("untitled" in chats[0], false)
  assert.equal(sources.find(({ name }) => name === "Cowork").count, 2)
  assert.ok(skippedFiles().some((path) => path.includes(join("other", "org"))))
  assert.ok(warn.mock.calls.some(({ arguments: [message] }) => /sessiondata\.img/.test(message)))
  assert.ok(warn.mock.calls.some(({ arguments: [message] }) => /skipped .*remote-session-spaces/.test(message)))

  const exportZip = join(home, "export.zip")
  writeFileSync(exportZip, zip("data-2026-12-01/conversations.json", JSON.stringify([
    { uuid: chatId, name: "Roadmap notes", updated_at: new Date(date).toISOString(), chat_messages: [] },
    { url: `https://claude.ai/cowork/${titled}`, title: "Weekly feedback digest", updated_at: new Date(date).toISOString() },
  ])))
  const rows = readExport(exportZip)
  assert.equal(feed.addClaude(rows), 2)
  assert.equal(feed.addClaude(rows), 2)

  await feed.refresh()
  ;({ chats } = feed.snapshot())
  assert.equal(chats.length, 3)
  const digest = chats.find(({ id }) => id === titled)
  assert.equal(digest.title, "Weekly feedback digest")
  assert.equal(digest.updatedAt, date)
  assert.equal(chats.find(({ id }) => id === chatId).title, "Roadmap notes")

  // A second process sees imports saved by the first.
  const other = createFeed({ home, claude: join(home, ".claude"), codex: join(home, ".codex"), desktop, storage })
  t.after(other.close)
  await other.ready
  assert.equal(other.snapshot().chats.find(({ id }) => id === titled).title, "Weekly feedback digest")
  assert.equal(readExport(exportZip).length, 2)
})
