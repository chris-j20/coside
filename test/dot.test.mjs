import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { createFeed } from "../server/feed.mjs"
import { replyPreview } from "../src/lib/claude-import.mjs"

test("Dot chats keep the latest cached title and preview, deduplicate threads, and remember marks", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "coside-dot-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const codex = join(home, ".codex")
  const accountId = "11111111-1111-4111-8111-111111111111"
  const first = `${accountId}~${"a".repeat(32)}`
  const second = `${accountId}~${"b".repeat(32)}`
  const secondRoot = "33333333-3333-4333-8333-333333333333"
  const deleted = `${accountId}~${"d".repeat(32)}`
  const otherAccount = `22222222-2222-4222-8222-222222222222~${"e".repeat(32)}`
  const date = Date.parse("2026-11-30T09:00:00Z")
  const time = (offset) => new Date(date + offset).toISOString()
  const url = (id) => `https://chatgpt.com/dots/${id}`
  const extraText = "More detail from the cached message. ".repeat(12)
  assert.equal(replyPreview("See the [progress tracker](https://examp"), "See the progress tracker")

  const options = { home, codex, storage: join(home, "coside") }
  const feed = createFeed({ ...options, dotEnabled: true })
  t.after(feed.close)
  await feed.ready
  assert.equal(feed.snapshot().sources.find(({ name }) => name === "Dot").count, 0)
  assert.deepEqual(feed.snapshot().chats, [])

  mkdirSync(codex)
  const database = new DatabaseSync(join(codex, ".codex-global-state.sqlite"))
  t.after(() => database.close())
  database.exec("CREATE TABLE settings (scope TEXT, key TEXT, value TEXT, PRIMARY KEY (scope, key))")
  const write = database.prepare("INSERT OR REPLACE INTO settings VALUES (?, ?, ?)")
  const profile = (id, display_name, updated_at) => ({ id, display_name, updated_at, status: "active" })
  write.run("account", "cloud-aeon-sidebar-cache-v1", JSON.stringify({ accountId, refreshStartedAtMs: date + 3_800, profilesByThreadId: {
    root: profile(first, "Older name", time(0)),
    duplicate: profile(first, "Duplicate", time(-1_000)),
    moreRecentMessage: {
      ...profile(second, "Older cache name", time(0)),
      messaging_room_preview: {
        message_preview: { latest_item_timestamp: time(3_000), preview: `**A cached message.**\n${extraText}` },
      },
    },
    another: {
      ...profile(second, "Current cache name", time(2_000)),
      active_root_thread_id: secondRoot,
      messaging_room_preview: { message_preview: { latest_item_timestamp: time(1_000), preview: "Older message" } },
    },
    removed: profile(deleted, "Removed from profile cache", time(0)),
    mismatched: profile(otherAccount, "Wrong account", time(0)),
    malformed: profile(`${first}/extra`, "Invalid link", time(0)),
  } }))
  write.run("older-account", "cloud-aeon-sidebar-cache-v1", "{ broken")
  const activityKey = `aeon-last-activity-v1:${secondRoot}`
  write.run("account", activityKey, String(date + 3_500))
  const primaryKey = "primary-aeon-selection-v1"
  const savePrimary = (name, offset) => write.run("account", primaryKey, JSON.stringify({
    accountId, response: { selection: { aeon_id: first, available: true }, profile: profile(first, name, time(offset)) },
  }))
  savePrimary("Older primary selection name", 4_000)
  write.run("account", `cloud-aeon-profiles-v1:${JSON.stringify([accountId, "user-test"])}`, JSON.stringify({
    [first]: { status: "available", profile: profile(first, "Current profile name", time(4_000)) },
    [deleted]: { status: "deleted" },
  }))

  await feed.refresh()
  const { chats, sources } = feed.snapshot()
  assert.deepEqual(sources.find(({ name }) => name === "Dot"), { name: "Dot", count: 2, detail: "ChatGPT Desktop cache" })
  assert.deepEqual(chats, [
    { id: first, kind: "dot", provider: "chatgpt", origin: "dot-cache@1", title: "Current profile name",
      project: "", updatedAt: date + 4_000, state: "unknown", href: url(first) },
    { id: second, kind: "dot", provider: "chatgpt", origin: "dot-cache@1", title: "Current cache name",
      project: "", updatedAt: date + 3_000, state: "unknown", href: url(second),
      activityAt: date + 3_500, preview: `A cached message. ${extraText}`.slice(0, 360), previewAt: date + 3_000 },
  ])
  assert.deepEqual(feed.setStarred({ kind: "dot", id: first, starred: true }), { starred: true })
  assert.deepEqual(feed.setFlagged({ kind: "dot", id: first, flagged: true }), { flagged: true })

  write.run("account", activityKey, String(date + 7_000))
  await feed.refresh()
  const withNewerActivity = feed.snapshot().chats.find(({ id }) => id === second)
  assert.equal(withNewerActivity.activityAt, date + 7_000)
  assert.equal(withNewerActivity.preview, undefined)

  savePrimary("Renamed in ChatGPT", 8_000)
  database.prepare("DELETE FROM settings WHERE key <> ?").run(primaryKey)
  await feed.refresh()
  assert.deepEqual(feed.snapshot().chats, [{ ...chats[0], title: "Renamed in ChatGPT", updatedAt: date + 8_000, starred: true, flagged: true }])

  const disabled = createFeed({ ...options, dotEnabled: false })
  t.after(disabled.close)
  await disabled.ready
  const hidden = disabled.snapshot()
  assert.deepEqual(hidden.chats, [])
  assert.equal(hidden.sources.some(({ name }) => name === "Dot"), false)
})
