import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { constants, createReadStream } from "node:fs"
import { access, appendFile, mkdir, readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { promisify } from "node:util"

const run = promisify(execFile)
const minute = 60_000
const providers = ["codex", "claude"]
const quotaKeys = ["primary", "secondary", "tertiary"]
// Cocodex partitions its existing history by Auckland date.
const fileDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Pacific/Auckland", dateStyle: "short" })
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const timestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null

function accountKey(usage) {
  if (/^[a-f0-9]{16}$/.test(usage?.accountKey)) return usage.accountKey
  const email = usage?.identity?.accountEmail || usage?.accountEmail
  return typeof email === "string" ? createHash("sha256").update(email).digest("hex").slice(0, 16) : null
}

function cleanQuota(entry) {
  if (!entry?.usage || entry.error) return { provider: entry?.provider, error: true }
  const { usage, rateWindowLabels } = entry
  const safe = { accountKey: accountKey(usage), updatedAt: timestamp(usage.updatedAt) === null ? null : usage.updatedAt }
  const labels = {}
  for (const key of quotaKeys) {
    const window = usage[key]
    if (!Number.isFinite(window?.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) continue
    safe[key] = {
      usedPercent: window.usedPercent,
      windowMinutes: Number.isFinite(window.windowMinutes) ? window.windowMinutes : null,
      resetsAt: timestamp(window.resetsAt) === null ? null : window.resetsAt,
    }
    const label = rateWindowLabels?.[key]
    if (typeof label === "string" && ["weekly", "session"].includes(label.toLowerCase())) labels[key] = label
  }
  return { provider: entry.provider, usage: safe, rateWindowLabels: labels }
}

function cleanTokens(entry) {
  if (entry?.error || !Array.isArray(entry?.daily)) return []
  return entry.daily.filter((day) => datePattern.test(day?.date) && Number.isSafeInteger(day.totalTokens) && day.totalTokens >= 0)
    .map(({ date, totalTokens }) => ({ date, totalTokens }))
}

export function normalizeUsage(record) {
  const at = timestamp(record?.recordedAt)
  if (record?.schemaVersion !== 1 || at === null) return null
  const quotaRows = Array.isArray(record.quotas?.providers) ? record.quotas.providers : []
  const tokenRows = Array.isArray(record.tokens?.providers) ? record.tokens.providers : []
  return { at, providers: Object.fromEntries(providers.map((provider) => {
    const { usage, rateWindowLabels } = cleanQuota(quotaRows.find((row) => row?.provider === provider))
    const tokens = cleanTokens(tokenRows.find((row) => row?.provider === provider))
    const windows = {}
    const measuredAt = timestamp(usage?.updatedAt)
    if (measuredAt !== null) for (const key of quotaKeys) {
      const window = usage[key]
      if (!window) continue
      const label = rateWindowLabels[key]?.toLowerCase()
      const name = window.windowMinutes === 10080 || label === "weekly" ? "weekly"
        : window.windowMinutes === 300 || label === "session" ? "session" : null
      if (name) windows[name] = { percent: window.usedPercent, measuredAt, resetsAt: timestamp(window.resetsAt) }
    }
    return [provider, { account: usage?.accountKey ?? null, windows, dailyTokens: tokens.length ? tokens : null }]
  })) }
}

async function query(executable, args) {
  let stdout
  try {
    ({ stdout } = await run(executable, args, { timeout: 25_000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 }))
  } catch (error) {
    // CodexBar can return valid data for one provider alongside a failed provider.
    stdout = error.stdout
  }
  try {
    const rows = JSON.parse(stdout)
    if (Array.isArray(rows)) return rows.filter((row) => providers.includes(row?.provider))
  } catch {}
  return []
}

export async function captureUsage(executable, directory, now = new Date()) {
  const [quotas, tokens] = await Promise.all([
    query(executable, ["usage", "--provider", "both", "--source", "oauth", "--format", "json"]),
    query(executable, ["cost", "--provider", "both", "--days", "2", "--format", "json"]),
  ])
  const record = {
    schemaVersion: 1,
    recordedAt: now.toISOString(),
    quotas: { providers: quotas.map(cleanQuota) },
    tokens: { providers: tokens.map((entry) => ({ provider: entry.provider, daily: cleanTokens(entry) })) },
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await appendFile(join(directory, `${fileDate.format(now)}.jsonl`), `${JSON.stringify(record)}\n`, { mode: 0o600 })
}

export function usageReader(directory) {
  const cache = new Map()

  async function readDay(name) {
    const file = join(directory, name)
    const { mtimeMs, size } = await stat(file)
    const saved = cache.get(name)
    if (saved?.mtimeMs === mtimeMs && saved.size === size) return saved.result
    const result = { samples: [], warnings: 0 }
    const input = createReadStream(file)
    const lines = createInterface({ input, crlfDelay: Infinity })
    try {
      for await (const line of lines) {
        if (!line.trim()) continue
        let sample
        try { sample = normalizeUsage(JSON.parse(line)) } catch {}
        if (sample) result.samples.push(sample)
        else result.warnings++
      }
    } finally {
      lines.close()
      input.destroy()
    }
    result.samples.sort((a, b) => a.at - b.at)
    if (cache.size >= 34 && !saved) cache.delete(cache.keys().next().value)
    cache.set(name, { mtimeMs, size, result })
    return result
  }

  return async (start, end) => {
    const result = { samples: [], firstCapturedAt: null, lastCapturedAt: null, warnings: 0 }
    let files
    try {
      files = (await readdir(directory)).filter((name) => name.endsWith(".jsonl") && datePattern.test(name.slice(0, -6))).sort()
    } catch (error) {
      if (error.code === "ENOENT") return result
      throw error
    }
    const first = `${fileDate.format(start)}.jsonl`
    const last = `${fileDate.format(end)}.jsonl`
    const previous = files.findLast((file) => file < first)
    for (const file of files) {
      const sample = (await readDay(file)).samples[0]
      if (sample) { result.firstCapturedAt = sample.at; break }
    }
    let baseline = null
    for (const file of files) {
      if (file !== previous && (file < first || file > last)) continue
      const { samples, warnings } = await readDay(file)
      result.warnings += warnings
      for (const sample of samples) {
        if (sample.at >= end) break
        if (sample.at < start) {
          if (!baseline || sample.at > baseline.at) baseline = sample
        } else result.samples.push(sample)
      }
    }
    if (baseline) result.samples.push(baseline)
    result.samples.sort((a, b) => a.at - b.at)
    result.samples = result.samples.filter((sample, index, all) => sample.at !== all[index - 1]?.at)
    result.lastCapturedAt = result.samples.at(-1)?.at ?? null
    return result
  }
}

async function codexBar(executable) {
  const candidates = executable ? [executable] : [
    "/Applications/CodexBar.app/Contents/Helpers/CodexBarCLI",
    "/opt/homebrew/bin/codexbar",
    "/usr/local/bin/codexbar",
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {}
  }
  return null
}

export function createUsageTracker({ home = homedir(),
  storage = process.env.COSIDE_DATA_DIR || join(home, "Library/Application Support/Coside"),
  history = process.env.COSIDE_USAGE_HISTORY_DIR,
  executable = process.env.COSIDE_CODEXBAR,
} = {}) {
  let timer, closed = false, captureError = false
  const ready = (async () => {
    const directory = history || join(storage, "usage")
    const cli = history ? null : await codexBar(executable)
    async function capture() {
      if (closed) return
      const now = new Date()
      try {
        const last = await stat(join(directory, `${fileDate.format(now)}.jsonl`)).catch(() => null)
        if (!last || now.getTime() - last.mtimeMs >= minute / 2) await captureUsage(cli, directory, now)
        captureError = false
      } catch {
        captureError = true
      } finally {
        if (!closed) timer = setTimeout(capture, Math.max(0, minute - (Date.now() - now.getTime()))).unref()
      }
    }
    if (cli) void capture()
    return { read: usageReader(directory), source: history ? "external" : cli ? "local" : "missing" }
  })()
  return {
    async read(start, end) {
      const { read, source } = await ready
      return { ...await read(start, end), source, captureError }
    },
    close() { closed = true; clearTimeout(timer) },
  }
}
