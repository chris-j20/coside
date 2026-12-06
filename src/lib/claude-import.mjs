export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const coworkId = /^(?:session_[a-zA-Z0-9]{15,64}|local_[a-f0-9-]{36})$/

export function claudeLink(value) {
  if (typeof value !== "string") return null
  if (uuid.test(value)) return { kind: "chat", id: value, href: `claude://claude.ai/chat/${value}` }
  const match = /^(?:https:\/\/claude\.ai|claude:\/\/claude\.ai)\/(chat|cowork)\/([^/?#]+)\/?(?:[?#].*)?$/.exec(value)
  if (!match) return null
  const [, kind, id] = match
  if (kind === "chat") return uuid.test(id) ? claudeLink(id) : null
  if (!coworkId.test(id) && !uuid.test(id)) return null
  return { kind, id, href: `https://claude.ai/cowork/${id}` }
}

export function timestamp(value) {
  const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN
  return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? ms : null
}

export function shortText(value, limit = 240) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : ""
}

export function replyPreview(value) {
  if (typeof value !== "string") return ""
  return shortText(value.slice(0, 1200)
    .replace(/^ {0,3}#{1,6}\s+/gm, "")
    .replace(/\[([^\]\n]+)\]\([^\n)]*(?:\)|$)/g, "$1")
    .replace(/\*\*|__|`/g, ""), 360)
}

export function assistantText(message) {
  if (typeof message?.content === "string") return replyPreview(message.content)
  if (!Array.isArray(message?.content)) return replyPreview(message?.text)
  const text = message.content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join(" ")
  return replyPreview(text || message.text)
}

function exportPreview(row) {
  const saved = replyPreview(row.preview)
  if (saved || !Array.isArray(row.chat_messages)) return saved
  for (let index = row.chat_messages.length - 1; index >= 0; index--) {
    const message = row.chat_messages[index]
    if (message?.sender !== "assistant") continue
    const preview = assistantText(message)
    if (preview) return preview
  }
  return ""
}

export function importClaude(value) {
  const rows = Array.isArray(value) ? value : value?.conversations
  if (!Array.isArray(rows)) throw new Error("Choose the conversations.json file from your Claude export.")

  return rows.flatMap((row) => {
    const link = claudeLink(row?.href ?? row?.url ?? row?.uuid ?? row?.id)
    const updatedAt = timestamp(row?.updated_at ?? row?.updatedAt ?? row?.created_at ?? row?.createdAt)
    if (!link || !updatedAt) return []
    const preview = exportPreview(row)
    const title = row.untitled === true ? "" : shortText(row.title ?? row.name)
    return [{
      ...link,
      provider: "claude",
      origin: typeof row.origin === "string" ? shortText(row.origin, 40) : "export@1",
      title: title || (link.kind === "cowork" ? "Cowork session" : "Untitled chat"),
      ...(!title && { untitled: true }),
      project: shortText(row.project?.name ?? row.project_name ?? row.project, 100),
      updatedAt,
      state: "unknown",
      ...(preview && { preview }),
    }]
  })
}
