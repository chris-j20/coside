import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { codexCalendar } from "../server/sources.mjs"
import { addDays, calendarDays, calendarLanes, calendarPeriod, calendarRanges, calendarWork, mergeCalendarTurns, overviewPeriods, summarizeActivity } from "../src/lib/calendar.mjs"

test("calendar periods follow local day, week, month, quarter and year boundaries", () => {
  const date = +new Date(2024, 1, 29, 23)
  const [day, threeDays, week, month, quarter, year] = calendarRanges.map((range) => calendarPeriod(date, range))
  assert.deepEqual(calendarDays(day.start, day.end), [+new Date(2024, 1, 29)])
  assert.equal(threeDays.end, +new Date(2024, 2, 3))
  assert.equal(week.start, +new Date(2024, 1, 26))
  assert.equal(month.end, +new Date(2024, 2, 1))
  assert.equal(quarter.end, +new Date(2024, 3, 1))
  assert.equal(year.end, +new Date(2025, 0, 1))
  assert.equal(overviewPeriods(month.start, month.end, calendarRanges[3]).filter(({ outside }) => !outside).length, 29)
  assert.equal(overviewPeriods(quarter.start, quarter.end, calendarRanges[4]).at(-1).end, quarter.end)
  assert.equal(overviewPeriods(year.start, year.end, calendarRanges[5]).length, 12)
})

test("quarter weeks belong to one month and are clipped at the quarter edges", () => {
  const range = calendarRanges[4]
  const quarter = calendarPeriod(+new Date(2026, 11, 6), range)
  const weeks = overviewPeriods(quarter.start, quarter.end, range)
  const dates = (month, day) => +new Date(2026, month, day)
  assert.equal(weeks[0].start, dates(9, 1))
  assert.equal(weeks.at(-1).end, +new Date(2027, 0, 1))
  assert.equal(weeks.find(({ start }) => start === dates(9, 26)).month, dates(9, 1))
  assert.equal(weeks.find(({ start }) => start === dates(10, 30)).month, dates(11, 1))
  assert.deepEqual([9, 10, 11].map((month) => weeks.filter((week) => week.month === dates(month, 1)).length), [5, 4, 5])
  assert.ok(weeks.slice(1).every((week, index) => weeks[index].end === week.start))
})

test("summary groups rank by recorded work when chat counts disagree", () => {
  const day = +new Date(2026, 11, 6)
  const hour = 3_600_000
  const blocks = [
    { key: "a", group: "No project", start: day, end: day + hour },
    { key: "b", group: "No project", start: day, end: day + hour },
    { key: "c", group: "coop", start: day, end: day + 6 * hour },
    { key: "d", group: "j20-host", start: day, end: day + 3 * hour },
    { key: "e", group: "Dot", start: day, end: day },
  ]
  const summary = summarizeActivity(blocks, day, addDays(day, 1))
  assert.equal(summary.work, 11 * hour)
  assert.deepEqual(summary.groups, [
    { name: "coop", chats: 1, work: 6 * hour },
    { name: "j20-host", chats: 1, work: 3 * hour },
    { name: "No project", chats: 2, work: 2 * hour },
    { name: "Dot", chats: 1, work: 0 },
  ])
})

test("calendar clips work at midnight and gives overlapping turns distinct lanes", () => {
  const day = +new Date(2026, 11, 6)
  const hour = 3_600_000
  const blocks = [
    { id: "one", key: "a", group: "Codex", start: day - hour, end: day + hour },
    { id: "two", key: "a", group: "Codex", start: day + hour / 2, end: day + hour * 2 },
    { id: "dot", key: "b", group: "Dot", start: day + hour * 3, end: day + hour * 3 },
  ]
  const segments = calendarLanes(blocks, day, 6)
  assert.deepEqual(segments.map(({ from, lane, lanes }) => [from, lane, lanes]), [[0, 0, 2], [30, 1, 2], [180, 0, 1]])
  const summary = summarizeActivity(blocks, day, addDays(day, 1))
  assert.equal(summary.chats, 2)
  assert.equal(summary.work, 2.5 * hour)
  assert.deepEqual(summary.groups, [
    { name: "Codex", chats: 1, work: 2.5 * hour },
    { name: "Dot", chats: 1, work: 0 },
  ])
})

test("calendar reads Codex turn durations, prompt times and the recorded model", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coside-calendar-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const day = +new Date(2026, 11, 6)
  const at = day + 3_600_000
  const state = new DatabaseSync(join(directory, "state_5.sqlite"))
  state.exec("CREATE TABLE threads (id TEXT, archived INTEGER, created_at INTEGER, model TEXT)")
  state.prepare("INSERT INTO threads VALUES ('chat', 0, ?, 'recorded-model')").run(day / 1000)
  state.close()
  const history = new DatabaseSync(join(directory, "thread_history_1.sqlite"))
  history.exec(`
    CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, started_at INTEGER, completed_at INTEGER, duration_ms INTEGER, status TEXT);
    CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, created_at_ms INTEGER, item_type TEXT);
  `)
  history.prepare("INSERT INTO thread_turns VALUES ('chat', 'turn', ?, ?, 60000, 'completed')").run(at / 1000, at / 1000 + 60)
  history.prepare("INSERT INTO thread_items VALUES ('chat', 'turn', ?, 'userMessage')").run(at + 250)
  history.close()
  const calendar = await codexCalendar(directory, [{ id: "chat", updatedAt: at + 60_000, state: "idle" }], day, addDays(day, 1), at + 60_000)
  assert.deepEqual(calendar, [{ id: "chat:turn", chatId: "chat", kind: "codex", model: "recorded-model", start: at, end: at + 60_000, prompts: [at + 250] }])
})

test("calendar joins nearby turns of one chat and model, keeping prompts and logged work", () => {
  const day = +new Date(2026, 11, 6)
  const minute = 60_000
  const at = (minutes) => day + minutes * minute
  const turns = [
    { id: "first", key: "a", group: "coop", model: "one", start: at(0), end: at(5), prompts: [at(1)] },
    { id: "other-chat", key: "b", group: "coop", model: "one", start: at(12), end: at(16), prompts: [] },
    { id: "follow-up", key: "a", group: "coop", model: "one", start: at(15), end: at(20), prompts: [at(15), at(17)] },
    { id: "new-model", key: "a", group: "coop", model: "two", start: at(21), end: at(24), prompts: [] },
    { id: "after-a-break", key: "a", group: "coop", model: "two", start: at(35), end: at(40), prompts: [] },
  ]
  const joined = mergeCalendarTurns(turns)
  assert.equal(joined.length, 4)
  const first = joined.find(({ id }) => id === "first")
  assert.deepEqual(first.work, [[at(0), at(5)], [at(15), at(20)]])
  assert.equal(first.end, at(20))
  assert.deepEqual(first.prompts, [at(1), at(15), at(17)])
  assert.deepEqual(turns[0].prompts, [at(1)])
  assert.equal(calendarWork(first, at(5), at(15)), 0)
  assert.equal(calendarWork(first, at(4), at(16)), 2 * minute)
  assert.deepEqual(summarizeActivity(joined, day, addDays(day, 1)), summarizeActivity(turns, day, addDays(day, 1)))
})
