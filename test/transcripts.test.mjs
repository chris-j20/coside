import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { claudeEntries, codexEntry, codexRolloutEntries, fileTranscript } from "../server/transcripts.mjs"

test("Codex transcript entries include displayable content and exclude injected context and tool output", () => {
  assert.equal(codexEntry("userMessage", { content: [{ type: "text", text: "Review the settings." }] }, "a").text,
    "Review the settings.")
  assert.equal(codexEntry("userMessage", { content: [{ type: "text", text: "<environment_context>private</environment_context>" }] }, "b"), null)
  assert.equal(codexEntry("reasoning", { summary: ["Checking settings"], content: ["private"] }, "c").text,
    "Checking settings")
  assert.equal(codexEntry("commandExecution", { aggregatedOutput: "private detail" }, "d").text, "Terminal command")
  assert.deepEqual(codexRolloutEntries({ type: "response_item", payload: { type: "message", content: [] } }, 0), [])
})

test("terminal history shows command summaries and the recorded command", () => {
  const read = codexEntry("commandExecution", {
    command: "/bin/zsh -lc 'sed -n 1,10p src/columns.jsx'",
    cwd: "/repo",
    commandActions: [{ type: "read", command: "sed -n 1,10p src/columns.jsx", path: "/repo/src/columns.jsx" }],
    aggregatedOutput: "private output",
  }, "read")
  assert.deepEqual(read, {
    id: "read", at: null, role: "activity", text: "Read src/columns.jsx", activityKind: "terminal", detail: "sed -n 1,10p src/columns.jsx",
  })
  const run = codexEntry("commandExecution", { command: "/bin/zsh -lc 'npm test && git diff --check'" }, "run")
  assert.equal(run.text, "Ran npm test && git diff --check")
  assert.equal(run.detail, "npm test && git diff --check")
  const [playwright] = codexRolloutEntries({ type: "event_msg", payload: {
    type: "exec_command_end", command: ["/bin/bash", "-lc", "playwright-cli -s calendar snapshot"],
  } }, 50)
  assert.equal(playwright.text, "Playwright · snapshot")
  assert.equal(playwright.activityKind, "terminal")
})

test("browser and JavaScript history use recorded titles and details", () => {
  const [browser] = codexRolloutEntries({ type: "event_msg", payload: {
    type: "mcp_tool_call_end", invocation: { server: "cua_repl", tool: "js", arguments: { title: "Checking the layout", code: "await tab.getAXState();" } },
    result: { text: "private output" },
  } }, 51)
  assert.deepEqual(browser, {
    id: "file:51", at: null, role: "activity", text: "Checking the layout", activityKind: "browser", detail: "await tab.getAXState();",
  })
  const script = codexEntry("mcpToolCall", { server: "node_repl", tool: "js", arguments: { code: "nodeRepl.write(42);" } }, "script")
  assert.equal(script.text, "Ran JavaScript")
  assert.equal(script.activityKind, "javascript")
  assert.equal(script.detail, "nodeRepl.write(42);")
})

test("transcript preserves commentary metadata for interim updates", () => {
  assert.equal(codexEntry("agentMessage", { text: "Checking the results.", phase: "commentary" }, "update").phase, "commentary")
  assert.equal(codexEntry("agentMessage", { text: "The check passed.", phase: "final_answer" }, "reply").phase, undefined)
  const [update] = codexRolloutEntries({ type: "event_msg", payload: {
    type: "agent_message", message: "Checking the results.", phase: "commentary",
  } }, 52)
  assert.equal(update.phase, "commentary")
})

test("Claude transcript pages use byte offsets, skip hidden events and retain block order", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coside-transcript-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, "test.jsonl")
  const record = (type, content, extra) => JSON.stringify({ type, message: { content }, ...extra })
  writeFileSync(path, [
    record("user", "Can you review this?"),
    record("assistant", [{ type: "text", text: "é".repeat(34000) }]),
    record("assistant", [{ type: "text", text: "I’ll check." }, { type: "tool_use", name: "Read" }, { type: "text", text: "All clear." }]),
    record("assistant", [{ type: "thinking", thinking: "hidden" }]),
    record("user", [{ type: "tool_result", content: "hidden" }]),
    record("assistant", "Subagent message", { isSidechain: true }),
    "partial{",
  ].join("\n"))
  const latest = fileTranscript(path, null, 2, claudeEntries)
  assert.deepEqual(latest.events.map(({ text }) => text), ["I’ll check.", "Read", "All clear."])
  assert.match(latest.nextBefore, /^file:\d+$/)
  const earlier = fileTranscript(path, Number(latest.nextBefore.slice(5)), 20, claudeEntries)
  assert.equal(earlier.nextBefore, null)
  assert.equal(earlier.events[0].text, "Can you review this?")
  assert.match(earlier.events[1].text, /^é{20,}/)
  assert.match(earlier.events[1].text, /\[Message shortened\]$/)
})
