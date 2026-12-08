import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTodos } from "../server/todos.mjs"

test("local chat todos persist independently and saving the same row twice is safe", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "coside-todos-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = createTodos(dir, { url: "", inbox: "" })
  const chat = { kind: "codex", id: "fixture" }
  const id = "10000000-0000-4000-8000-000000000001"
  const input = { id, text: "Review the draft" }
  await Promise.all([first.update(chat, input), first.update(chat, input)])
  await first.update(chat, { id, done: true })
  const reopened = createTodos(dir, { url: "", inbox: "" })
  assert.deepEqual((await reopened.read()).todos, [{ id, chatKey: "codex:fixture", text: input.text, done: true }])
  await assert.rejects(reopened.update({ ...chat, id: "other" }, input), /different chat/)
  await reopened.update(chat, { id, deleted: true })
  assert.deepEqual((await first.read()).todos, [])
})

test("Coop sync stays on localhost and View in Coop uses the configured HTTPS origin", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "coside-coop-link-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const request = t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    todos: [{ itemId: "manual:item", id: "linked", chatKey: "codex:fixture", text: "Review", done: false }],
  })))
  const todos = createTodos(dir, {
    url: "http://127.0.0.1:4357", inbox: "personal", webUrl: "https://coop.example.ts.net:8857",
  })
  const result = await todos.read()
  assert.equal(request.mock.calls[0].arguments[0].href, "http://127.0.0.1:4357/api/coside/todos")
  assert.equal(request.mock.calls[0].arguments[1].headers["X-Coop-Inbox"], "personal")
  assert.equal(result.todos[0].coopHref, "https://coop.example.ts.net:8857/inboxes/personal/items/manual%3Aitem")
})
