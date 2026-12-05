import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { createFeed } from "../server/feed.mjs"
import { claudeLink, importClaude } from "../src/lib/claude-import.mjs"
import { groupChats } from "../src/lib/recency.mjs"

const id = "11111111-1111-4111-8111-111111111111"
const claudeId = "22222222-2222-4222-8222-222222222222"

test("the feed reads Codex receipts and displayable updates, and imports bounded Claude previews", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "coside-test-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const code = join(home, ".claude")
  const codex = join(home, ".codex")
  const desktop = join(home, "desktop")
  const storage = join(home, "coside")
  const project = join(home, "Projects", "customer-app")
  const date = Date.now()

  function write(path, text) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const loose = "55555555-5555-4555-8555-555555555555"
  write(join(codex, "automations", "active", "automation.toml"),
    `kind = "heartbeat"\nstatus = "ACTIVE"\ntarget_thread_id = "${id}"\n`)
  write(join(codex, "automations", "paused", "automation.toml"),
    `kind = "heartbeat"\nstatus = "PAUSED"\ntarget_thread_id = "${loose}"\n`)

  const db = new DatabaseSync(join(codex, "state_5.sqlite"))
  db.exec(`
    CREATE TABLE threads (id TEXT, cwd TEXT, source TEXT, title TEXT, name TEXT, updated_at INTEGER, archived INTEGER, project_id TEXT, thread_source TEXT, recency_at_ms INTEGER);
    CREATE TABLE projects (id TEXT, name TEXT);
    CREATE TABLE project_roots (project_id TEXT, path TEXT);
    CREATE TABLE thread_read_receipts (thread_id TEXT, first_unread_turn TEXT);
    INSERT INTO projects VALUES ('one', 'Customer Portal');
  `)
  db.prepare("INSERT INTO project_roots VALUES ('one', ?)").run(project)
  const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'user', NULL)")
  insert.run(id, join(project, "some", "subfolder"), "vscode", "Original prompt", "Refine the navigation", Math.floor(date / 1000), 0)
  insert.run("33333333-3333-4333-8333-333333333333", project, '{"subagent":"worker"}', "Subtask", null, 10, 0)
  insert.run("44444444-4444-4444-8444-444444444444", project, "vscode", "Archived chat", null, 10, 1)
  db.prepare("INSERT INTO thread_read_receipts VALUES (?, ?)").run(id, "new-turn")
  db.close()

  const history = new DatabaseSync(join(codex, "thread_history_1.sqlite"))
  history.exec(`
    CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, rollout_ordinal INTEGER, status TEXT);
    CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, rollout_ordinal INTEGER, item_type TEXT, item_json TEXT);
  `)
  history.prepare("INSERT INTO thread_turns VALUES (?, ?, ?, ?)").run(id, "new-turn", 1, "inProgress")
  const insertItem = history.prepare("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?)")
  insertItem.run(id, "new-turn", 2, "agentMessage", JSON.stringify({ text: "The app is loading." }))
  insertItem.run(id, "new-turn", 3, "reasoning", JSON.stringify({
    summary: ["**Checking routes**", "The sidebar can read its local feed."],
    content: ["private reasoning"],
  }))
  insertItem.run(id, "new-turn", 4, "reasoning", JSON.stringify({ summary: [], content: ["private reasoning"] }))
  history.close()

  write(join(code, "projects", "-project", `${claudeId}.jsonl`), [
    { type: "user", cwd: project, message: { content: "Original Claude prompt" } },
    { type: "assistant", message: { content: [{ type: "text", text: "The buttons now work." }] } },
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "private thinking" }] } },
  ].map((event) => JSON.stringify(event)).join("\n"))
  write(join(desktop, "claude-code-sessions", "org", "user", "local_session.json"), JSON.stringify({
    cliSessionId: claudeId, title: "Review the change", originCwd: project, lastActivityAt: date, completedTurns: 1,
  }))

  const feed = createFeed({ home, claude: code, codex, desktop, storage })
  t.after(feed.close)
  await feed.ready
  const { chats } = feed.snapshot()
  assert.equal(chats.length, 2)
  assert.deepEqual(chats.find((chat) => chat.kind === "codex"), {
    id, kind: "codex", provider: "codex", title: "Refine the navigation", project: "Customer Portal",
    updatedAt: Math.floor(date / 1000) * 1000, href: `codex://threads/${id}`, state: "running",
    unread: true, scheduled: true, preview: "Checking routes The sidebar can read its local feed.",
  })
  assert.equal(chats.find((chat) => chat.kind === "code").title, "Review the change")
  assert.equal(chats.find((chat) => chat.kind === "code").preview, "The buttons now work.")

  assert.equal(feed.addClaude([{ uuid: id, name: "Imported", updated_at: new Date(date).toISOString(),
    chat_messages: [{ sender: "assistant", text: "Previous reply" },
      { sender: "assistant", text: "Latest exported reply." },
      { sender: "human", text: "never persist this body" }] }]), 1)
  assert.equal(feed.addClaude([{ url: "https://claude.ai/cowork/session_123456789abcdefghijklm", title: "Cowork task", updatedAt: date }]), 1)
  const imported = feed.snapshot().chats
  assert.equal(imported.length, 4)
  assert.equal(imported.find((chat) => chat.kind === "chat").href, `claude://claude.ai/chat/${id}`)
  assert.equal(imported.find((chat) => chat.kind === "chat").preview, "Latest exported reply.")
  assert.equal(imported.find((chat) => chat.kind === "cowork").state, "unknown")
  assert.doesNotMatch(readFileSync(join(storage, "claude-chats.json"), "utf8"), /never persist|chat_messages/)

  const writer = new DatabaseSync(join(codex, "thread_history_1.sqlite"))
  writer.prepare("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?)").run(id, "new-turn", 5, "agentMessage",
    JSON.stringify({ text: "The route check passed." }))
  writer.prepare("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?)").run(id, "new-turn", 6, "agentMessage",
    JSON.stringify({ text: "\n<heartbeat><decision>NOTIFY</decision><message>Background payload</message></heartbeat>" }))
  writer.close()
  const stateWriter = new DatabaseSync(join(codex, "state_5.sqlite"))
  const addScratch = stateWriter.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, NULL, ?, 0, ?, ?, ?)")
  const scratch = join(home, "Documents", "scratch", "arbitrary-folder")
  const lastConversation = date - 32 * 86_400_000
  addScratch.run(loose, scratch, "cli", "Loose chat", date / 1000, null, "user", lastConversation)
  addScratch.run("66666666-6666-4666-8666-666666666666", scratch, "exec", "Assigned chat", date / 1000, "one", "automation", 0)
  stateWriter.close()
  await feed.refresh()
  const updated = feed.snapshot().chats
  assert.equal(updated.find((chat) => chat.kind === "codex" && chat.id === id).preview, "The route check passed.")
  assert.equal(updated.find(({ title }) => title === "Loose chat").project, "")
  assert.equal(updated.find(({ title }) => title === "Loose chat").scheduled, false)
  assert.equal(updated.find(({ title }) => title === "Loose chat").headless, undefined)
  assert.equal(updated.find(({ title }) => title === "Loose chat").updatedAt, lastConversation)
  assert.equal(updated.find(({ title }) => title === "Assigned chat").project, "Customer Portal")
  assert.equal(updated.find(({ title }) => title === "Assigned chat").scheduled, true)
  assert.equal(updated.find(({ title }) => title === "Assigned chat").headless, true)
  assert.equal(updated.find(({ title }) => title === "Assigned chat").updatedAt, date)

  const order = updated.map((chat) => `${chat.kind}:${chat.id}`)
  assert.throws(() => feed.setStarred({ kind: "codex", id: "unknown", starred: true }), /no longer in the feed/)
  assert.deepEqual(feed.setStarred({ kind: "codex", id, starred: true }), { starred: true })

  const reopened = createFeed({ home, claude: code, codex, desktop, storage })
  t.after(reopened.close)
  await reopened.ready
  const afterStar = reopened.snapshot().chats
  assert.deepEqual(afterStar.map((chat) => `${chat.kind}:${chat.id}`), order)
  assert.deepEqual(afterStar.filter((chat) => chat.starred).map((chat) => [chat.kind, chat.id]), [["codex", id]])
  assert.deepEqual(reopened.setFlagged({ kind: "codex", id, flagged: true }), { flagged: true })
  assert.deepEqual(feed.snapshot().chats.filter((chat) => chat.flagged).map((chat) => [chat.kind, chat.id]), [["codex", id]])
  reopened.setStarred({ kind: "codex", id, starred: false })
  assert.equal(feed.snapshot().chats.some((chat) => chat.starred), false)

  const receipts = new DatabaseSync(join(codex, "state_5.sqlite"))
  receipts.prepare("UPDATE thread_read_receipts SET first_unread_turn=NULL WHERE thread_id=?").run(id)
  receipts.close()
  await reopened.refresh()
  const afterRead = reopened.snapshot().chats.find((chat) => chat.kind === "codex" && chat.id === id)
  assert.equal(afterRead.unread, false)
  assert.equal(afterRead.flagged, true)
  const flagNote = "Still needs to be factored into future state\nKeep this for the next review."
  assert.deepEqual(reopened.saveFlagNote({ kind: "codex", id, flagNote }), { flagNote })
  reopened.setFlagged({ kind: "codex", id, flagged: false })
  assert.equal(feed.snapshot().chats.some((chat) => chat.flagged), false)
  assert.equal(feed.snapshot().chats.find((chat) => chat.kind === "codex" && chat.id === id).flagNote, flagNote)
  feed.setFlagged({ kind: "codex", id, flagged: true })
  assert.equal(reopened.snapshot().chats.find((chat) => chat.flagged).flagNote, flagNote)
  feed.saveFlagNote({ kind: "codex", id, flagNote: "" })
  assert.equal(reopened.snapshot().chats.find((chat) => chat.flagged).flagNote, undefined)
})

test("only known Claude routes are accepted and active chats stay above recency groups", () => {
  assert.equal(claudeLink(`https://claude.ai.evil.test/chat/${id}`), null)
  assert.equal(claudeLink("https://claude.ai/cowork/new"), null)
  assert.equal(claudeLink(`https://claude.ai/chat/${id}?tab=recents`).href, `claude://claude.ai/chat/${id}`)
  assert.deepEqual(importClaude([{ uuid: id, name: "No activity date" }]), [])
  const now = new Date(2027, 11, 2, 10, 30)
  const earlier = new Date(2027, 11, 2, 8, 45)
  const chats = [
    { updatedAt: +now, state: "idle" },
    { updatedAt: +new Date(2027, 11, 1, 10, 0), state: "idle" },
    { updatedAt: +new Date(2027, 10, 25, 10, 0), state: "running" },
    { updatedAt: +earlier, state: "idle" },
    { updatedAt: +new Date(2026, 9, 12, 13, 0), state: "idle" },
    { updatedAt: +new Date(2027, 10, 29, 18, 10), state: "idle" },
    { updatedAt: null, state: "unknown" },
    { updatedAt: +new Date(2027, 10, 26, 9, 45), state: "idle" },
  ]
  const groups = groupChats(chats, now)
  const hourly = new Intl.DateTimeFormat(undefined, { hour: "numeric", hour12: true })
  assert.deepEqual(groups, [
    { label: "Active", rows: [chats[2]] },
    { label: hourly.format(now), rows: [chats[0]] },
    { label: hourly.format(earlier), rows: [chats[3]] },
    { label: "Yesterday", rows: [chats[1]] },
    { label: "Monday", relative: "3 days ago", rows: [chats[5]] },
    { label: "Fri, 26 Nov", relative: "6 days ago", rows: [chats[7]] },
    { label: "Mon, 12 Oct 2026", relative: "1 year ago", rows: [chats[4]] },
    { label: "Unknown date", rows: [chats[6]] },
  ])
})
