import { midnight } from "./recency.mjs"

export const calendarRanges = [
  { id: "day", label: "Day", days: 1 },
  { id: "three-days", label: "3 days", days: 3 },
  { id: "week", label: "Week", days: 7 },
  { id: "month", label: "Month", months: 1 },
  { id: "quarter", label: "Quarter", months: 3 },
  { id: "year", label: "Year", months: 12 },
]

export function addDays(at, days) {
  return midnight(new Date(at), days)
}

function monday(at) {
  return addDays(at, -((new Date(at).getDay() + 6) % 7))
}

function addMonths(at, count) {
  const date = new Date(at)
  return +new Date(date.getFullYear(), date.getMonth() + count, 1)
}

export function calendarPeriod(at, range) {
  if (range.months) {
    const date = new Date(at)
    const start = +new Date(date.getFullYear(), Math.floor(date.getMonth() / range.months) * range.months, 1)
    return { start, end: addMonths(start, range.months) }
  }
  const start = range.id === "week" ? monday(at) : addDays(at, 0)
  return { start, end: addDays(start, range.days) }
}

export function shiftPeriod(start, range, direction) {
  return range.months ? addMonths(start, range.months * direction) : addDays(start, range.days * direction)
}

export function calendarDays(start, end) {
  const days = []
  for (let at = start; at < end; at = addDays(at, 1)) days.push(at)
  return days
}

export function overviewPeriods(start, end, range) {
  if (range.id === "year") {
    return Array.from({ length: 12 }, (_, index) => ({ start: addMonths(start, index), end: addMonths(start, index + 1) }))
  }
  if (range.id === "quarter") {
    const weeks = []
    for (let at = monday(start); at < end; at = addDays(at, 7)) {
      const weekStart = Math.max(at, start)
      const weekEnd = Math.min(addDays(at, 7), end)
      // The week belongs to its Thursday's month, within the quarter's boundaries.
      const thursday = Math.min(weekEnd - 1, Math.max(weekStart, addDays(at, 3)))
      weeks.push({ start: weekStart, end: weekEnd, month: addMonths(thursday, 0) })
    }
    return weeks
  }
  return calendarDays(monday(start), addDays(monday(addDays(end, -1)), 7))
    .map((at) => ({ start: at, end: addDays(at, 1), outside: at < start || at >= end }))
}

export function wallMinute(at) {
  const date = new Date(at)
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60
}

export function mergeCalendarTurns(blocks) {
  const byChat = new Map()
  for (const block of blocks) {
    if (!byChat.has(block.key)) byChat.set(block.key, [])
    byChat.get(block.key).push(block)
  }
  const merged = []
  for (const turns of byChat.values()) {
    let previous
    for (const turn of turns.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))) {
      if (previous && previous.model === turn.model && turn.start - previous.end <= 10 * 60_000) {
        previous.end = Math.max(previous.end, turn.end)
        previous.prompts.push(...turn.prompts)
        previous.work.push([turn.start, turn.end])
      } else {
        previous = { ...turn, prompts: [...turn.prompts], work: [[turn.start, turn.end]] }
        merged.push(previous)
      }
    }
  }
  return merged
}

export function calendarWork(block, start, end) {
  return (block.work ?? [[block.start, block.end]]).reduce((sum, [from, to]) =>
    sum + Math.max(0, Math.min(end, to) - Math.max(start, from)), 0)
}

export function summarizeActivity(blocks, start, end) {
  const chats = new Set()
  const groups = new Map()
  let work = 0
  for (const block of blocks) {
    if (block.start >= end || block.end < start || (block.end === start && block.start < start)) continue
    chats.add(block.key)
    const duration = calendarWork(block, start, end)
    if (!groups.has(block.group)) groups.set(block.group, { chats: new Set(), work: 0 })
    const group = groups.get(block.group)
    group.chats.add(block.key)
    group.work += duration
    work += duration
  }
  const breakdown = [...groups].map(([name, group]) => ({ name, chats: group.chats.size, work: group.work }))
    .sort((a, b) => b.work - a.work || b.chats - a.chats || a.name.localeCompare(b.name))
  return { chats: chats.size, work, groups: breakdown }
}

export function calendarLanes(blocks, day, minimum) {
  const nextDay = addDays(day, 1)
  const segments = blocks.flatMap((block) => {
    if (block.start >= nextDay || block.end < day || (block.end === day && block.start < day)) return []
    const from = block.start <= day ? 0 : Math.min(wallMinute(block.start), 1440 - minimum)
    const to = block.end >= nextDay ? 1440 : Math.max(from + minimum, wallMinute(block.end))
    return [{ ...block, from, to, lane: 0, lanes: 1 }]
  }).sort((a, b) => a.from - b.from || b.to - a.to || a.id.localeCompare(b.id))

  let cluster = []
  let ends = []
  function finish() {
    for (const segment of cluster) segment.lanes = ends.length
    cluster = []
    ends = []
  }
  for (const segment of segments) {
    if (cluster.length && segment.from >= Math.max(...ends)) finish()
    const free = ends.findIndex((end) => end <= segment.from)
    segment.lane = free === -1 ? ends.length : free
    ends[segment.lane] = segment.to
    cluster.push(segment)
  }
  finish()
  return segments
}

export function calendarColor(group) {
  let hash = 0
  for (const char of group) hash = (Math.imul(hash, 31) + char.codePointAt(0)) | 0
  return `oklch(0.73 0.125 ${(hash >>> 0) % 360})`
}
