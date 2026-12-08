import assert from "node:assert/strict"
import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { api } from "../server/api.mjs"
import { captureUsage, createUsageTracker, normalizeUsage } from "../server/usage.mjs"
import { quotaSeries, tokenBuckets } from "../src/lib/usage.mjs"

const start = Date.parse("2026-12-05T11:00:00Z")
const minute = 60_000

function record(offset, usedPercent, totalTokens, options = {}) {
  const recordedAt = new Date(start + offset * minute).toISOString()
  return {
    schemaVersion: 1,
    recordedAt,
    quotas: { providers: [{ provider: "codex", usage: {
      accountEmail: options.account ?? "person@example.com",
      updatedAt: options.measuredAt ?? recordedAt,
      secondary: { usedPercent, windowMinutes: 10080 },
    } }] },
    tokens: { providers: [{ provider: "codex", daily: [{ date: options.day ?? "2026-12-06", totalTokens }] }] },
  }
}

test("existing history is read-only and the API returns a baseline without account details", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "coside-usage-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(join(directory, "2026-12-05.jsonl"), `${JSON.stringify(record(-1, 20, 100, { day: "2026-12-05" }))}\n`)
  const file = join(directory, "2026-12-06.jsonl")
  await writeFile(file, [record(2, 25, 40), record(0, 24, 30), record(0, 24, 30)].map((row) => JSON.stringify(row)).join("\n") + '\n{"partial":\n')
  const usage = createUsageTracker({ history: directory })
  t.after(usage.close)
  const url = `/api/usage?start=${start}&end=${start + 4 * minute}`
  function request(path, headers = {}) {
    return new Promise((resolve) => {
      let status
      api({ method: "GET", url: path, headers: { host: "127.0.0.1", ...headers } }, {
        writeHead(code) { status = code },
        end(body) { resolve({ status, body }) },
      }, null, usage)
    })
  }
  const { status, body } = await request(url)
  const data = JSON.parse(body)
  assert.equal(status, 200)
  assert.equal(data.source, "external")
  assert.equal(data.warnings, 1)
  assert.deepEqual(data.samples.map(({ at }) => at), [start - minute, start, start + 2 * minute])
  assert.equal(data.firstCapturedAt, start - minute)
  assert.equal(data.lastCapturedAt, start + 2 * minute)
  assert.ok(!body.includes("person@example.com"))
  assert.equal((await request(url, { "sec-fetch-site": "cross-site" })).status, 403)
  assert.equal((await request("/api/usage")).status, 400)
  await appendFile(file, `${JSON.stringify(record(3, 27, 50))}\n`)
  assert.equal((await usage.read(start, start + 4 * minute)).lastCapturedAt, start + 3 * minute)
})

test("local capture accepts partial CLI success and writes private, bounded records", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "coside-capture-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const executable = join(directory, "codexbar")
  const { quotas, tokens } = record(0, 40, 123)
  tokens.providers[0].projects = [{ name: "Private project" }]
  await writeFile(executable, `#!${process.execPath}
const quota = process.argv[2] === "usage"
console.log(JSON.stringify(quota ? ${JSON.stringify(quotas.providers)} : ${JSON.stringify(tokens.providers)}))
process.exitCode = 1
`, { mode: 0o700 })
  await captureUsage(executable, directory, new Date(start))
  const file = join(directory, "2026-12-06.jsonl")
  const raw = await readFile(file, "utf8")
  assert.doesNotMatch(raw, /person@example\.com|Private project/)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const sample = normalizeUsage(JSON.parse(raw))
  assert.equal(sample.providers.codex.windows.weekly.percent, 40)
  assert.equal(sample.providers.codex.dailyTokens[0].totalTokens, 123)
  assert.equal(sample.providers.claude.dailyTokens, null)
})

test("chart series leave quota gaps and skip token counter corrections", () => {
  const samples = [
    record(-1, 20, 100, { day: "2026-12-05" }),
    record(0, 21, 10),
    record(1, 3, 30),
    record(2, 4, 40, { account: "another@example.com" }),
    record(3, 5, 35, { measuredAt: new Date(start - minute).toISOString() }),
    record(9, 6, 500),
  ].map(normalizeUsage)
  const { segments, increases } = quotaSeries(samples, "codex", "weekly")
  assert.deepEqual(segments.map((points) => points.length), [3, 1, 1])
  assert.deepEqual(increases.map((point) => [point.at, point.remaining]), [[start + minute, 97]])
  const buckets = tokenBuckets(samples, start, start + 10 * minute, 5)
  assert.deepEqual(buckets.map(({ codex, claude }) => [codex, claude]), [[40, null], [null, null]])
})
