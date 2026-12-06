import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { CalendarDays, ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  addDays, calendarColor, calendarDays, calendarLanes, calendarPeriod, calendarRanges, calendarWork,
  mergeCalendarTurns, overviewPeriods, shiftPeriod, summarizeActivity, wallMinute,
} from "@/lib/calendar.mjs"
import { ChatDialog, localTranscript } from "./columns"

const fullDate = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" })
const shortDate = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" })
const weekdayLabel = new Intl.DateTimeFormat(undefined, { weekday: "short" })
const monthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" })
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
const groupOptions = ["Project", "Tool", "Model"]
const groupsPerCell = 2
const chatKey = ({ kind, id }) => `${kind}:${id}`
const chatCount = (count) => `${count} ${count === 1 ? "chat" : "chats"}`
const durationLabel = (ms) => ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`

function setting(key) {
  try { return localStorage.getItem(`coside.calendar.${key}`) } catch { return null }
}

function rangeLabel(start, end, range) {
  if (range.id === "year") return String(new Date(start).getFullYear())
  if (range.id === "quarter") return `Q${new Date(start).getMonth() / 3 + 1} ${new Date(start).getFullYear()}`
  if (range.id === "month") return monthLabel.format(start)
  return fullDate.formatRange(start, addDays(end, -1))
}

function useActivity(start, end, retry) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let disposed = false
    let timer, request
    async function load() {
      request = new AbortController()
      const timeout = setTimeout(() => request.abort(), 15_000)
      try {
        const response = await fetch(`/api/calendar?start=${start}&end=${end}`, { signal: request.signal })
        if (!response.ok) throw new Error()
        const { blocks } = await response.json()
        if (!disposed) setResult({ start, end, blocks, error: "" })
      } catch {
        if (!disposed) setResult((previous) => ({ start, end, error: "Chat activity couldn’t be loaded.",
          blocks: previous?.start === start && previous.end === end ? previous.blocks : [] }))
      } finally {
        clearTimeout(timeout)
        if (!disposed) timer = setTimeout(load, 15_000)
      }
    }
    void load()
    return () => { disposed = true; clearTimeout(timer); request?.abort() }
  }, [start, end, retry])
  return result?.start === start && result.end === end ? result : null
}

function calendarBlocks(chats, blocks, start, end, group, services) {
  const byKey = new Map(chats.map((chat) => [chatKey(chat), chat]))
  const recorded = new Set()
  function describe(block, key, chat) {
    const label = group === "Project" ? chat.project || "No project"
      : group === "Tool" ? services[chat.kind] : block.model || "Unknown model"
    return { ...block, key, chat, group: label }
  }
  const dated = blocks.flatMap((block) => {
    const key = `${block.kind}:${block.chatId}`
    const chat = byKey.get(key)
    if (!chat) return []
    recorded.add(key)
    return [describe(block, key, chat)]
  })
  for (const [key, chat] of byKey) {
    const at = chat.activityAt ?? chat.updatedAt
    if (Number.isFinite(at) && at >= start && at < end && !recorded.has(key)) {
      dated.push(describe({ id: key, start: at, end: at, prompts: [] }, key, chat))
    }
  }
  return dated
}

function ActivityBlock({ block, day, hourHeight, onOpen, services }) {
  const { chat, from, to, lane, lanes } = block
  const endOfDay = addDays(day, 1)
  const point = block.start === block.end
  const joined = block.work.length > 1
  const time = point ? timeLabel.format(block.start) : timeLabel.formatRange(Math.max(day, block.start), Math.min(endOfDay - 1, block.end))
  const work = joined ? calendarWork(block, day, endOfDay) : 0
  const description = `${chat.title} · ${block.group} · ${time}${work ? ` · ${durationLabel(work)} of work` : ""}`
  function position(at) {
    const minute = at <= day ? 0 : at >= endOfDay ? 1440 : wallMinute(at)
    return Math.min(100, Math.max(0, (minute - from) / (to - from) * 100))
  }
  const props = {
    className: "calendar-block", title: description,
    "data-point": point, "data-joined": joined, "data-small": (to - from) * hourHeight / 60 < 21,
    style: {
      "--block-color": calendarColor(block.group), "--block-top": `${from / 14.4}%`, "--block-height": `${(to - from) / 14.4}%`,
      "--block-left": `${lane / lanes * 100}%`, "--block-width": `${100 / lanes}%`,
    },
  }
  const content = <>
    {joined && block.work.map(([start, end], index) => {
      const top = position(start)
      const height = position(end) - top
      return height > 0 && <span key={index} className="calendar-work-band" aria-hidden="true" style={{ top: `${top}%`, height: `${height}%` }} />
    })}
    {block.prompts.filter((at) => at >= Math.max(day, block.start) && at < endOfDay).map((at, index) =>
      <i key={index} className="calendar-prompt" aria-hidden="true" style={{ top: `${position(at)}%` }} />)}
    {chat.kind === "dot" && <span className="dot-icon calendar-dot-icon" aria-hidden />}
    <span className="calendar-block-title">{chat.title}</span>
  </>
  if (localTranscript(chat)) return <button {...props} type="button" aria-label={`Open ${description} transcript`}
    onClick={(event) => onOpen({ chat, trigger: event.currentTarget })}>{content}</button>
  const browser = chat.href.startsWith("https://")
  return <a {...props} href={chat.href} aria-label={`Open ${description} in ${services[chat.kind]}`}
    target={browser ? "_blank" : undefined} rel={browser ? "noreferrer" : undefined}>{content}</a>
}

function TimeGrid({ start, end, blocks, now, hourHeight, onOpen, onDay, services, scroll }) {
  const groupedBlocks = useMemo(() => mergeCalendarTurns(blocks), [blocks])
  const days = calendarDays(start, end)
  const today = addDays(+now, 0)
  return <div className="calendar-scroll" ref={scroll} tabIndex={0} role="region" aria-label="Hourly chat activity">
    <div className="calendar-time-grid" style={{ "--calendar-days": days.length, "--calendar-hour": `${hourHeight}px` }}>
      <div className="calendar-day-head calendar-time-head" title={Intl.DateTimeFormat().resolvedOptions().timeZone}>Local</div>
      {days.map((day) => {
        const { chats, work } = summarizeActivity(blocks, day, addDays(day, 1))
        return <button key={day} type="button" className="calendar-day-head" aria-current={day === today ? "date" : undefined}
          aria-label={`Open ${fullDate.format(day)}, ${chatCount(chats)}${work ? `, ${durationLabel(work)} of work` : ""}`}
          onClick={() => onDay(day)}>
          <strong>{shortDate.format(day)}</strong><span>{chatCount(chats)}{work > 0 && ` · ${durationLabel(work)}`}</span>
        </button>
      })}
      <div className="calendar-hours" aria-hidden="true">{Array.from({ length: 24 }, (_, hour) => <span key={hour}>{String(hour).padStart(2, "0")}:00</span>)}</div>
      {days.map((day) => <div key={day} className="calendar-day-track" role="group" aria-label={fullDate.format(day)}>
        {calendarLanes(groupedBlocks, day, 9 / hourHeight * 60).map((block) => <ActivityBlock key={block.id} block={block} day={day}
          hourHeight={hourHeight} onOpen={onOpen} services={services} />)}
        {day === today && <div className="calendar-now" style={{ top: `${wallMinute(+now) / 14.4}%` }}
          aria-label={`Current time ${timeLabel.format(now)}`} />}
      </div>)}
    </div>
  </div>
}

function CalendarOverview({ start, end, range, blocks, now, drill }) {
  const month = range.id === "month"
  const quarter = range.id === "quarter"
  const periods = overviewPeriods(start, end, range).map((period) => period.outside ? period
    : { ...period, ...summarizeActivity(blocks, period.start, period.end) })
  const peak = Math.max(0, ...periods.map(({ work = 0 }) => work))
  const monthColumns = new Map()
  if (quarter) {
    for (const period of periods) {
      if (!monthColumns.has(period.month)) monthColumns.set(period.month, [])
      monthColumns.get(period.month).push(period)
    }
  }

  function renderPeriod({ start: at, end: until, outside, chats, work, groups }) {
    if (outside) return <div className="calendar-overview-outside" key={at} aria-hidden="true" />
    const label = month ? String(new Date(at).getDate()) : range.id === "year" ? monthLabel.format(at) : shortDate.formatRange(at, addDays(until, -1))
    const target = month ? "day" : range.id === "year" ? "month" : "week"
    const detail = `${month ? fullDate.format(at) : label}, ${chatCount(chats)}${work ? `, ${durationLabel(work)} of work` : ""}`
    const breakdown = groups.map(({ name, chats, work }) => `${name} · ${chatCount(chats)}${work ? ` · ${durationLabel(work)}` : ""}`).join("\n")
    const breakdownId = `calendar-breakdown-${at}`
    const slices = groups.filter((group) => group.work > 0)
    const more = groups.length - groupsPerCell
    return <button type="button" className="calendar-period-cell" key={at} aria-label={`Open ${target} ${detail}`}
      aria-describedby={breakdown ? breakdownId : undefined} aria-current={at <= +now && +now < until ? "date" : undefined}
      title={breakdown ? `${detail}\n\n${breakdown}` : detail}
      onClick={() => drill(at, target)}>
      <strong>{label}</strong>
      <span>{chatCount(chats)}{work > 0 && ` · ${durationLabel(work)}`}</span>
      {work > 0 && <span className="calendar-summary-bar" aria-hidden="true"
        style={{ width: `${work / peak * 100}%`, "--slice-gap-limit": `${12 / slices.length}%` }}>
        {slices.map(({ name, work }) => <i key={name} style={{ flexGrow: work, background: calendarColor(name) }} />)}
      </span>}
      {groups.length > 0 && <>
        <span className="calendar-summary-groups" aria-hidden="true">
          {groups.slice(0, groupsPerCell).map(({ name, chats, work }) => <span className="calendar-summary-group" key={name}>
            <i style={{ background: calendarColor(name) }} />
            <span className="calendar-summary-group-name">{name}</span>
            <span className="calendar-summary-group-total">{work ? durationLabel(work) : chatCount(chats)}</span>
          </span>)}
          {more > 0 && <span className="calendar-summary-more">+{more} more</span>}
        </span>
        <span className="sr-only" id={breakdownId}>{breakdown}</span>
      </>}
    </button>
  }

  return <div className={quarter ? "calendar-scroll calendar-scroll-quarter" : "calendar-scroll"}
    tabIndex={0} role="region" aria-label={`${range.label} chat activity`}>
    <div className={`calendar-overview calendar-overview-${range.id}`}>
      {quarter ? [...monthColumns].map(([at, weeks]) => <section key={at} className="calendar-quarter-month" aria-labelledby={`calendar-quarter-${at}`}>
        <h3 id={`calendar-quarter-${at}`}>{monthLabel.format(at)}</h3>
        <div className="calendar-quarter-weeks">{weeks.map(renderPeriod)}</div>
      </section>) : <>
        {month && periods.slice(0, 7).map(({ start }) => <span className="calendar-weekday" key={start}>{weekdayLabel.format(start)}</span>)}
        {periods.map(renderPeriod)}
      </>}
    </div>
  </div>
}

export function ChatCalendar({ chats, services, now, version, loading, error, markError, reload }) {
  const [range, setRange] = useState(() => calendarRanges.find(({ id }) => id === setting("range")) ?? calendarRanges[2])
  const [group, setGroup] = useState(() => groupOptions.find((value) => value === setting("group")) ?? "Project")
  const [anchor, setAnchor] = useState(null)
  const [groupFilter, setGroupFilter] = useState(null)
  const [selected, setSelected] = useState(null)
  const [dateOpen, setDateOpen] = useState(false)
  const [zoom, setZoom] = useState(null)
  const [fit, setFit] = useState(24)
  const [retry, setRetry] = useState(0)
  const scroll = useRef(null)
  const { start, end } = calendarPeriod(anchor ?? +now, range)
  const activity = useActivity(start, end, retry)
  const blocks = useMemo(() => calendarBlocks(chats, activity?.blocks ?? [], start, end, group, services),
    [chats, activity, start, end, group, services])
  const { groups } = summarizeActivity(blocks, start, end)
  groups.sort((a, b) => b.chats - a.chats)
  const visible = groupFilter === null ? blocks : blocks.filter((block) => block.group === groupFilter)
  const selectedChat = selected && (chats.find((chat) => chatKey(chat) === chatKey(selected.chat)) ?? selected.chat)
  const hourly = Boolean(range.days)
  const hourHeight = zoom ?? fit

  useEffect(() => {
    try {
      localStorage.setItem("coside.calendar.range", range.id)
      localStorage.setItem("coside.calendar.group", group)
    } catch { /* The controls still work for this window. */ }
  }, [range.id, group])

  useLayoutEffect(() => {
    if (!hourly) return
    const node = scroll.current
    const observer = new ResizeObserver(() => setFit(Math.min(96, Math.max(16, Math.floor((node.clientHeight - 46) / 24)))))
    observer.observe(node)
    return () => observer.disconnect()
  }, [hourly])

  function drill(day, id) {
    setAnchor(day)
    setRange(calendarRanges.find((item) => item.id === id))
  }

  const first = new Date(start)
  const dateValue = `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, "0")}-${String(first.getDate()).padStart(2, "0")}`
  return <section className="calendar-view" aria-label="Chat calendar">
    <div className="calendar-toolbar">
      <div className="calendar-navigation" role="group" aria-label="Calendar navigation">
        <Button variant="outline" size="sm" onClick={() => setAnchor(null)}>Today</Button>
        <Button variant="ghost" size="icon-sm" aria-label="Previous period" title="Previous period"
          onClick={() => setAnchor(shiftPeriod(start, range, -1))}><ChevronLeft size={15} aria-hidden /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Next period" title="Next period"
          onClick={() => setAnchor(shiftPeriod(start, range, 1))}><ChevronRight size={15} aria-hidden /></Button>
        <h2 aria-live="polite">{rangeLabel(start, end, range)}</h2>
        <Popover open={dateOpen} onOpenChange={setDateOpen}>
          <PopoverTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Go to date" title="Go to date">
            <CalendarDays size={15} aria-hidden />
          </Button></PopoverTrigger>
          <PopoverContent className="calendar-date-popover" align="start">
            <form onSubmit={(event) => {
              event.preventDefault()
              const at = Date.parse(`${new FormData(event.currentTarget).get("date")}T00:00:00`)
              if (Number.isFinite(at)) { setAnchor(at); setDateOpen(false) }
            }}>
              <input type="date" name="date" aria-label="Calendar date" defaultValue={dateValue} required />
              <Button type="submit" variant="outline" size="sm">Go</Button>
            </form>
          </PopoverContent>
        </Popover>
      </div>
      <div className="calendar-options">
        <div className="layout-switch" role="group" aria-label="Calendar range">
          {calendarRanges.map((item) => <Button key={item.id} variant="ghost" size="sm" aria-pressed={range === item}
            onClick={() => setRange(item)}>{item.label}</Button>)}
        </div>
        <div className="layout-switch" role="group" aria-label="Group by">
          {groupOptions.map((value) => <Button key={value} variant="ghost" size="sm" aria-pressed={group === value}
            onClick={() => { setGroup(value); setGroupFilter(null) }}>{value}</Button>)}
        </div>
        {hourly && <div className="calendar-zoom" role="group" aria-label="Calendar zoom">
          <Button variant="ghost" size="sm" onClick={() => setZoom(null)}>Fit</Button>
          <Button variant="ghost" size="icon-sm" aria-label="Zoom out" disabled={hourHeight <= 16}
            onClick={() => setZoom(Math.max(16, hourHeight - 8))}><Minus size={14} aria-hidden /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="Zoom in" disabled={hourHeight >= 96}
            onClick={() => setZoom(Math.min(96, hourHeight + 8))}><Plus size={14} aria-hidden /></Button>
        </div>}
      </div>
    </div>
    {(groups.length > 0 || groupFilter !== null) && <div className="calendar-legend" role="group" aria-label={`${group} groups`}>
      {groupFilter !== null && <Button variant="ghost" size="sm" onClick={() => setGroupFilter(null)}>Show all</Button>}
      {groups.map(({ name, chats }) => <Button key={name} variant="outline" size="sm" className="calendar-group-chip"
        aria-pressed={groupFilter === name} onClick={() => setGroupFilter(groupFilter === name ? null : name)}>
        <i aria-hidden="true" style={{ background: calendarColor(name) }} />{name}<span className="chip-count">{chats}</span>
      </Button>)}
    </div>}
    {(error || markError || activity?.error) && <p className="error-message" role="status">{error || markError || activity.error} <button
      onClick={() => { reload(); setRetry((value) => value + 1) }}>Retry</button></p>}
    {!error && (loading || !activity) && <p className="calendar-message" role="status">Reading chat activity…</p>}
    {!loading && activity && !visible.length && <p className="calendar-message" role="status">No chat activity in this period.</p>}
    {hourly ? <TimeGrid start={start} end={end} blocks={visible} now={now} hourHeight={hourHeight} onOpen={setSelected}
      onDay={(day) => drill(day, "day")} services={services} scroll={scroll} />
      : <CalendarOverview start={start} end={end} range={range} blocks={visible} now={now} drill={drill} />}
    {visible.length > 0 && <p className="calendar-foot">{hourly ? "Dots mark prompts · Darker bands show work · Click a block to open its chat" : "Bars show recorded work by group · The busiest period fills the scale"}</p>}
    {selectedChat && <ChatDialog key={chatKey(selectedChat)} chat={selectedChat} name={services[selectedChat.kind]}
      now={now} version={version} trigger={selected.trigger} onDismiss={() => setSelected(null)} />}
  </section>
}
