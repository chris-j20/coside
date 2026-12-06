import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import { shortText, timestamp } from "../src/lib/claude-import.mjs"

export const codexItemTypes = [
  "userMessage", "agentMessage", "reasoning", "plan",
  "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch",
]

export function parseRecord(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function textOf(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.filter((block) => ["text", "input_text", "output_text"].includes(block?.type))
    .map((block) => block.text).filter((text) => typeof text === "string").join("\n\n")
}

function boundedText(value) {
  return value.length > 24_000 ? value.slice(0, 24_000) + "\n\n[Message shortened]" : value
}

function entry(id, at, role, text, label) {
  if (typeof text !== "string") return null
  const value = text.trim()
  if (!value || /^<(?:heartbeat|environment_context|system-reminder)\b/i.test(value) ||
      /^#\s+AGENTS\.md instructions\b/i.test(value)) return null
  return {
    id: String(id), at: timestamp(at), role, ...(label && { label }),
    text: boundedText(value),
  }
}

function toolEntry(id, at, text, activityKind, detail) {
  const event = entry(id, at, "activity", text)
  const code = typeof detail === "string" ? detail.trim() : ""
  return event && { ...event, activityKind, ...(code && { detail: boundedText(code) }) }
}

const shellName = /^(?:\S+\/)?(?:bash|zsh|sh)$/

function commandText(value) {
  if (Array.isArray(value)) {
    if (value.length === 3 && shellName.test(value[0]) && /^-l?c$/.test(value[1]) && typeof value[2] === "string") return value[2]
    return value.filter((argument) => typeof argument === "string").join(" ")
  }
  if (typeof value !== "string") return ""
  const wrapped = /^(?:\S+\/)?(?:bash|zsh|sh)\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(value.trim())
  return wrapped?.[2] ?? value
}

function commandActivity(item, id, at) {
  const command = commandText(item.command)
  const actions = item.commandActions ?? item.parsed_cmd
  const action = Array.isArray(actions) ? actions[0] : null
  const parsed = typeof action?.command === "string" ? action.command : ""
  const firstLine = shortText((parsed || command).trim().split("\n")[0], 160)
  const playwright = /^(?:(?:npx|bunx|pnpm exec)\s+)?["']?(?:[^\s"']*\/)?(?:playwright-cli|playwright_cli\.sh|playwright)["']?(?:\s+|$)(.*)/.exec(firstLine)
  const path = typeof action?.path === "string" && item.cwd && action.path.startsWith(`${item.cwd}/`)
    ? action.path.slice(item.cwd.length + 1) : action?.path || action?.name
  const target = shortText(path, 160)
  let text = firstLine ? `${item.status === "inProgress" ? "Running" : "Ran"} ${firstLine}` : "Terminal command"
  if (playwright) {
    const operation = playwright[1].replace(/^(?:-s|--session)(?:=|\s+)\S+\s*/, "").split(/\s/)[0]
    text = operation ? `Playwright · ${operation}` : "Playwright"
  } else if (action?.type === "read" && target) text = `Read ${target}`
  else if (action?.type === "search" && action.query) text = `Searched ${shortText(action.query, 160)}`
  return toolEntry(id, at, text, "terminal", command || parsed)
}

function toolActivity(item, id, at) {
  const call = item.invocation ?? item
  const tool = shortText(call.tool) || shortText(call.name)
  const server = shortText(call.server) || shortText(call.namespace) || (tool.startsWith("mcp__") ? tool.split("__")[1] : "")
  const name = tool.split("__").at(-1)
  const browser = /cua_repl|playwright/i.test(server) || /^browser_/.test(name)
  const javascript = name === "js" || /node_repl/i.test(server)
  if (!browser && !javascript) return entry(id, at, "activity", tool || "Tool call")
  const rawArgs = call.arguments
  const args = typeof rawArgs === "string" ? parseRecord(rawArgs) : rawArgs
  const action = name.replace(/^browser_/, "").replace(/_/g, " ")
  const fallback = browser ? (action && action !== "js" ? `Browser · ${action}` : "Browser script") : "Ran JavaScript"
  const title = shortText(args?.title || args?.description, 180)
  return toolEntry(id, at, title || fallback, browser ? "browser" : "javascript", args?.code || args?.script)
}

export function codexEntry(type, item, id, at) {
  if (!item) return null
  switch (type) {
    case "userMessage": return entry(id, at, "user", textOf(item.content) || item.text)
    case "agentMessage": {
      const event = entry(id, at, "assistant", item.text)
      return event && item.phase === "commentary" ? { ...event, phase: "commentary" } : event
    }
    case "reasoning": return entry(id, at, "activity",
      Array.isArray(item.summary) ? item.summary.map((part) => typeof part === "string" ? part : part?.text).filter(Boolean).join("\n\n") : "",
      "Progress")
    case "plan": return entry(id, at, "activity", item.text, "Plan")
    case "commandExecution": return commandActivity(item, id, at)
    case "fileChange": return entry(id, at, "activity", "File changes")
    case "webSearch": return entry(id, at, "activity", "Web search")
    case "mcpToolCall":
    case "dynamicToolCall": return toolActivity(item, id, at)
    default: return null
  }
}

export function codexRolloutEntries(record, offset) {
  const item = record?.payload
  if (!item) return []
  const id = `file:${offset}`
  let event
  if (record.type === "event_msg") {
    if (item.type === "user_message") event = entry(id, record.timestamp, "user", item.message)
    if (item.type === "agent_message") event = codexEntry("agentMessage", { text: item.message, phase: item.phase }, id, record.timestamp)
    if (item.type === "exec_command_end") event = codexEntry("commandExecution", item, id, record.timestamp)
    if (item.type === "patch_apply_end") event = codexEntry("fileChange", item, id, record.timestamp)
    if (item.type === "web_search_end") event = codexEntry("webSearch", item, id, record.timestamp)
    if (item.type === "mcp_tool_call_end") event = codexEntry("mcpToolCall", item, id, record.timestamp)
  } else if (record.type === "response_item" && item.type === "reasoning") {
    event = codexEntry("reasoning", item, id, record.timestamp)
  }
  return event ? [event] : []
}

export function claudeEntries(record, offset) {
  if (record?.isSidechain || record?.isMeta || record?.toolUseResult) return []
  const { type, message, timestamp: at } = record ?? {}
  if ((type !== "user" && type !== "assistant") || !message) return []
  const content = message.content
  if (Array.isArray(content) && content.some((block) => block?.type === "tool_result")) return []
  const role = type === "user" ? "user" : "assistant"
  if (!Array.isArray(content) || role === "user") {
    const message = entry(`file:${offset}`, at, role, textOf(content))
    return message ? [message] : []
  }
  return content.flatMap((block, index) => {
    const id = `file:${offset}.${index}`
    const event = block?.type === "tool_use" ? block.name === "Bash"
      ? commandActivity({ command: block.input?.command }, id, at)
      : toolActivity({ tool: block.name, arguments: block.input }, id, at)
      : entry(id, at, role, textOf([block]))
    return event ? [event] : []
  })
}

const chunkSize = 64 * 1024
const pageBudget = 4 * 1024 * 1024

// Page backwards by byte offset, keeping UTF-8 records intact at chunk boundaries.
export function fileTranscript(path, before, limit, toEntries) {
  const fd = openSync(path, "r")
  try {
    let position = Math.min(before ?? Infinity, fstatSync(fd).size)
    const minimum = Math.max(0, position - pageBudget)
    let carry = Buffer.alloc(0)
    const events = []
    while (position > minimum) {
      const start = Math.max(minimum, position - chunkSize)
      const chunk = Buffer.alloc(position - start)
      const read = readSync(fd, chunk, 0, chunk.length, start)
      const bytes = Buffer.concat([chunk.subarray(0, read), carry])
      let end = bytes.length
      while (end > 0) {
        const newline = bytes.lastIndexOf(10, end - 1)
        if (newline < 0) break
        events.unshift(...toEntries(parseRecord(bytes.toString("utf8", newline + 1, end)), start + newline + 1))
        end = newline
        if (events.length >= limit) {
          return { events, nextBefore: `file:${start + newline + 1}` }
        }
      }
      carry = bytes.subarray(0, end)
      position = start
    }
    if (position === 0 && carry.length) events.unshift(...toEntries(parseRecord(carry.toString("utf8")), 0))
    return { events, nextBefore: position > 0 ? `file:${position}` : null }
  } finally {
    closeSync(fd)
  }
}

export function emptyTranscript() {
  return { events: [], nextBefore: null }
}
