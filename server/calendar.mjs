import { createReadStream, statSync } from "node:fs"
import { createInterface } from "node:readline"
import { shortText, timestamp } from "../src/lib/claude-import.mjs"
import { claudeEntries, codexRolloutEntries, parseRecord } from "./transcripts.mjs"

export function overlaps(block, start, end) {
  return block.start < end && (block.end > start || (block.start === block.end && block.start === start))
}

const cachedFiles = new Map()

export async function readCalendarFile(path, kind) {
  try {
    const { size, mtimeMs } = statSync(path)
    const version = `${size}:${mtimeMs}`
    const cached = cachedFiles.get(path)
    if (cached?.version === version) return await cached.blocks
    const blocks = readTurns(path, kind)
    cachedFiles.set(path, { version, blocks })
    return await blocks.catch((error) => {
      if (cachedFiles.get(path)?.blocks === blocks) cachedFiles.delete(path)
      throw error
    })
  } catch (error) {
    if (error.code === "ENOENT") cachedFiles.delete(path)
    return []
  }
}

async function readTurns(path, kind) {
  const input = createReadStream(path)
  const lines = createInterface({ input, crlfDelay: Infinity })
  const blocks = []
  let turn = null
  let model = ""

  function finish() {
    if (turn) blocks.push(turn)
    turn = null
  }

  function start(at) {
    finish()
    turn = { start: at, end: at, model, prompts: [] }
  }

  try {
    for await (const line of lines) {
      if (kind === "codex" && !/"(?:task_started|task_complete|turn_aborted|user_message|agent_message|turn_context)"/.test(line)) continue
      const record = parseRecord(line)
      const at = timestamp(record?.timestamp)
      if (!at || record.isSidechain || record.isMeta) continue

      if (kind === "codex") {
        if (record.type === "turn_context") {
          model = shortText(record.payload?.model, 100) || model
          if (turn) turn.model = model
          continue
        }
        if (record.type !== "event_msg") continue
        const type = record.payload?.type
        if (type === "task_started") start(at)
        if (type === "user_message" && codexRolloutEntries(record, 0).some(({ role }) => role === "user")) {
          if (!turn) start(at)
          turn.prompts.push(at)
        }
        if (turn) turn.end = Math.max(turn.end, at)
        if (type === "task_complete" || type === "turn_aborted") finish()
      } else if (record.type === "user" && claudeEntries(record, 0).some(({ role }) => role === "user")) {
        model = ""
        start(at)
        turn.prompts.push(at)
      } else if (record.type === "assistant" && record.message && record.message.model !== "<synthetic>") {
        model = shortText(record.message.model, 100) || model
        // An unfinished exchange can span silent gaps in the log.
        if (!turn || at - turn.end > 30 * 60_000) start(at)
        turn.model = model
        turn.end = Math.max(turn.end, at)
        if (["end_turn", "stop_sequence", "max_tokens", "refusal"].includes(record.message.stop_reason)) finish()
      }
    }
    finish()
    return blocks
  } finally {
    lines.close()
    input.destroy()
  }
}
