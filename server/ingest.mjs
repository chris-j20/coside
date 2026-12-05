// Command-line ingest for Coside.
//   node server/ingest.mjs --dry-run                 Counts per source and three sample rows. Writes nothing.
//   node server/ingest.mjs import-export <zip|json>  Saves chat links from a Claude data export.
//   node server/ingest.mjs import-export <zip> --dry-run
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { inflateRawSync } from "node:zlib"
import { importClaude } from "../src/lib/claude-import.mjs"
import { createFeed } from "./feed.mjs"
import { skippedFiles } from "./sources.mjs"

// Reads one file from a zip archive without extracting anything to disk.
export function readZipEntry(zip, wanted) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error("This file is not a zip archive.")
  const entries = zip.readUInt16LE(eocd + 10)
  let offset = zip.readUInt32LE(eocd + 16)
  if (entries === 0xffff || offset === 0xffffffff) throw new Error("Zip64 exports aren’t supported. Unzip it and pass conversations.json.")

  for (let index = 0; index < entries; index++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("The zip directory is damaged.")
    const method = zip.readUInt16LE(offset + 10)
    const compressed = zip.readUInt32LE(offset + 20)
    const nameLength = zip.readUInt16LE(offset + 28)
    const extraLength = zip.readUInt16LE(offset + 30)
    const commentLength = zip.readUInt16LE(offset + 32)
    const local = zip.readUInt32LE(offset + 42)
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (!wanted(name)) continue

    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error("The zip entry is damaged.")
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const data = zip.subarray(start, start + compressed)
    if (method === 0) return data
    if (method === 8) return inflateRawSync(data)
    throw new Error(`Unsupported zip compression method ${method}.`)
  }
  return null
}

export function readExport(path) {
  const file = readFileSync(path)
  if (file.readUInt32LE(0) !== 0x04034b50) return JSON.parse(file.toString("utf8"))
  const conversations = readZipEntry(file, (name) => basename(name) === "conversations.json")
  if (!conversations) throw new Error("The export has no conversations.json.")
  return JSON.parse(conversations.toString("utf8"))
}

function sample(chat) {
  const { id, kind, origin, title, project, updatedAt, href, state, preview } = chat
  return {
    id: `${kind}:${id}`, origin, title, project: project || undefined,
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null, href, state,
    preview: preview ? `${preview.slice(0, 80)}…` : undefined,
  }
}

async function main(args) {
  const dryRun = args.includes("--dry-run")
  const [command, path] = args.filter((arg) => arg !== "--dry-run")
  const feed = createFeed()
  try {
    await feed.ready
    if (command === "import-export") {
      if (!path) throw new Error("Pass the path to your Claude export zip or conversations.json.")
      const rows = importClaude(readExport(path))
      const counts = Object.groupBy(rows, (row) => row.kind)
      console.log(`Export: ${rows.length} conversations (${Object.entries(counts).map(([kind, list]) => `${kind} ${list.length}`).join(", ") || "none"})`)
      if (dryRun) {
        rows.slice(0, 3).forEach((row) => console.log(sample(row)))
        console.log("Dry run: nothing was saved.")
      } else if (rows.length) {
        feed.addClaude(rows)
        console.log("Saved. Re-importing the same export updates these rows instead of adding copies.")
      }
      return
    }
    if (command || !dryRun) throw new Error("Usage: node server/ingest.mjs --dry-run | import-export <zip|json> [--dry-run]")

    const { sources, chats } = feed.snapshot()
    for (const { name, count, detail } of sources) console.log(`${name.padEnd(12)} ${String(count).padStart(5)}  ${detail}`)
    const skipped = skippedFiles()
    if (skipped.length) console.log(`Skipped ${skipped.length} unreadable file(s):\n  ${skipped.join("\n  ")}`)
    const claude = chats.filter((chat) => chat.provider === "claude")
    const picks = ["cowork", "code", "chat"].map((kind) => claude.find((chat) => chat.kind === kind)).filter(Boolean)
    for (const chat of claude) if (picks.length < 3 && !picks.includes(chat)) picks.push(chat)
    console.log("\nSample rows:")
    picks.slice(0, 3).forEach((chat) => console.log(sample(chat)))
    console.log("\nDry run: nothing was saved.")
  } finally {
    feed.close()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
