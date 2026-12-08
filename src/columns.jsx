import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Activity, ArrowDown, ArrowUpRight, CalendarDays, ChartNoAxesCombined, ChevronRight, Code, Columns3, List, PanelTop, Terminal, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { parseMarkdownBlocks } from "@/lib/markdown"

const wideWindow = "(min-width: 760px)"
const columnsBatch = 8
const columnHistoryPage = 24
const earlierThreshold = 48
const latestThreshold = 28
const ranges = [
  ["today", "Today"],
  ["recent", "Last 5 minutes"],
  ["week", "Last 7 days"],
]
const layouts = [
  ["list", "List", List],
  ["columns", "Columns", Columns3],
  ["calendar", "Calendar", CalendarDays],
  ["usage", "Usage", ChartNoAxesCombined],
]

export function useChatLayout() {
  const [wide, setWide] = useState(() => window.matchMedia(wideWindow).matches)
  const [layout, setLayout] = useState(() => {
    try {
      const saved = localStorage.getItem("coside.wideLayout")
      return layouts.some(([value]) => value === saved) ? saved : "columns"
    } catch {
      return "columns"
    }
  })
  useEffect(() => {
    const media = window.matchMedia(wideWindow)
    const update = () => setWide(media.matches)
    media.addEventListener("change", update)
    update()
    return () => media.removeEventListener("change", update)
  }, [])
  function chooseLayout(value) {
    setLayout(value)
    try { localStorage.setItem("coside.wideLayout", value) } catch { /* The layout still works for this window. */ }
  }
  return { wide, layout: wide ? layout : "list", chooseLayout }
}

export function LayoutSwitch({ layout, chooseLayout }) {
  return <div className="layout-switch" role="group" aria-label="Views">
    {layouts.map(([value, label, Icon]) => <Button key={value} variant="ghost" size="sm"
      aria-pressed={layout === value} onClick={() => chooseLayout(value)}>
      <Icon size={14} aria-hidden /> {label}
    </Button>)}
  </div>
}

const chatKey = ({ kind, id }) => `${kind}:${id}`
export const localTranscript = ({ kind }) => kind === "codex" || kind === "code"
const isActive = ({ state }) => state === "running" || state === "waiting"
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
const dateLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })

function ChatStatus({ chat, name, now }) {
  const active = isActive(chat)
  const today = chat.updatedAt && new Date(chat.updatedAt).toDateString() === now.toDateString()
  return <div className="column-meta">
    <span>{chat.kind === "dot" && <span className="dot-icon" aria-hidden />}{[name, chat.project].filter(Boolean).join(" · ")}</span>
    {active
      ? <span className="column-state" data-state={chat.state}><i aria-hidden />{chat.state === "running" ? "Working" : "Waiting"}</span>
      : chat.updatedAt && <time dateTime={new Date(chat.updatedAt).toISOString()}>{(today ? timeLabel : dateLabel).format(chat.updatedAt)}</time>}
  </div>
}

async function loadTranscript(kind, id, limit, controller, before) {
  const params = new URLSearchParams({ id, kind, limit })
  if (before !== undefined) params.set("before", before)
  const timeout = window.setTimeout(() => controller.abort(new DOMException("The transcript took too long to load.", "TimeoutError")), 5000)
  try {
    const response = await fetch(`/api/transcript?${params}`, { signal: controller.signal })
    const page = await response.json()
    if (!response.ok) throw new Error(page.error || "The transcript couldn’t be read.")
    return page
  } finally {
    window.clearTimeout(timeout)
  }
}

const eventOrder = new Intl.Collator(undefined, { numeric: true })
const mergeEntries = (entries) => [...new Map(entries.map((entry) => [entry.id, entry])).values()]
  .sort((a, b) => eventOrder.compare(a.id, b.id))
const pageSource = (page) => (page?.events[0]?.id ?? page?.nextBefore)?.split(":")[0]

async function loadRecentTranscript(kind, id, limit, controller, previous) {
  let page = await loadTranscript(kind, id, limit, controller)
  const lastEvent = previous?.events.at(-1)?.id
  if (!lastEvent || pageSource(previous) !== pageSource(page)) return page

  // Backfill any gap when more than a page arrived since the last refresh.
  const lastPosition = Number.parseInt(lastEvent.split(":")[1], 10)
  while (page.nextBefore && Number.parseInt(page.nextBefore.split(":")[1], 10) > lastPosition) {
    const earlier = await loadTranscript(kind, id, limit, controller, page.nextBefore)
    if (earlier.nextBefore === page.nextBefore) break
    page = { events: [...earlier.events, ...page.events], nextBefore: earlier.nextBefore }
  }
  return page
}

function inlineMarkdown(text) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\))/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith("`") && part.endsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
    return <Fragment key={index}>{link ? link[1] : part}</Fragment>
  })
}

function ReplyText({ text }) {
  return <div className="transcript-markdown">{parseMarkdownBlocks(text).map((block, index) => {
    if (block.type === "code") return <pre key={index}><code>{block.code}</code></pre>
    if (block.type === "ul" || block.type === "ol") {
      const ListTag = block.type
      return <ListTag key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}>{inlineMarkdown(item)}</li>)}</ListTag>
    }
    return <p key={index}>{inlineMarkdown(block.text.replace(/^#{1,6}\s+/, ""))}</p>
  })}</div>
}

function browserCompletionTitle(text) {
  const marker = /^::browser-complete\{title=("(?:[^"\\]|\\.)*")\}$/.exec(text.trim())
  if (!marker) return ""
  try {
    return JSON.parse(marker[1]).replace(/\s+/g, " ").trim()
  } catch {
    return ""
  }
}

function TranscriptEntry({ event, name, compact }) {
  const { at, role, text, label, activityKind, detail } = event
  const completion = role === "assistant" && browserCompletionTitle(text)
  if (completion) return <div className="transcript-activity transcript-browser-complete" data-transcript-entry>
    <PanelTop size={13} aria-hidden />
    <div><strong>Browser complete</strong> · {completion}</div>
  </div>
  if (role === "activity" && activityKind) {
    const Icon = { terminal: Terminal, browser: PanelTop, javascript: Code }[activityKind] ?? Activity
    const row = <><Icon size={13} aria-hidden /><span className="transcript-tool-title">{text}</span></>
    return <div className="transcript-activity transcript-tool" data-transcript-entry>
      {detail ? <details className="transcript-tool-details">
        <summary className="transcript-tool-row" title={text}>
          <ChevronRight className="transcript-tool-chevron" size={12} aria-hidden />{row}
        </summary>
        <pre tabIndex={0}><code>{detail}</code></pre>
      </details> : <div className="transcript-tool-row" title={text}>{row}</div>}
    </div>
  }
  const shownText = compact && text.length > 550 ? text.slice(0, 550) + "…" : text
  if (role === "activity") return <div className="transcript-activity" data-transcript-entry>
    <Activity size={13} aria-hidden />
    <div>{label && <strong>{label}</strong>}<ReplyText text={shownText} /></div>
  </div>
  const commentary = role === "assistant" && event.phase === "commentary"
  const messageClass = role === "user" ? "transcript-outgoing" : commentary ? "transcript-commentary" : ""
  return <article className={`transcript-message ${messageClass}`} data-transcript-entry>
    <div className="transcript-speaker">
      <strong>{role === "user" ? "You" : commentary ? "Update" : name}</strong>
      {!compact && at && <time dateTime={new Date(at).toISOString()}>{dateLabel.format(at)}</time>}
    </div>
    <div className="transcript-bubble">
      {role === "user" ? <p className="transcript-prompt">{shownText}</p> : <ReplyText text={shownText} />}
    </div>
  </article>
}

function Transcript({ chat, name, version, compact = false }) {
  const { id, kind } = chat
  const limit = compact ? columnHistoryPage : 40
  const supported = localTranscript(chat)
  const [history, setHistory] = useState(null)
  const [error, setError] = useState("")
  const [historyError, setHistoryError] = useState("")
  const [retry, setRetry] = useState(0)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [atLatest, setAtLatest] = useState(true)
  const list = useRef(null)
  const content = useRef(null)
  const follow = useRef(true)
  const readingAnchor = useRef(null)
  const paging = useRef(null)
  const currentHistory = useRef(null)
  const refresh = isActive(chat) ? version : chat.updatedAt
  const events = history?.events ?? []
  const nextBefore = history?.nextBefore

  function preservePosition() {
    const node = list.current
    if (follow.current || !node) return
    const top = node.getBoundingClientRect().top
    const entry = [...node.querySelectorAll("[data-transcript-entry]")]
      .find((element) => element.getBoundingClientRect().bottom > top + 1)
    if (entry) readingAnchor.current = { entry, offset: entry.getBoundingClientRect().top - top }
  }

  useEffect(() => {
    if (!supported) return
    const controller = new AbortController()
    void loadRecentTranscript(kind, id, limit, controller, currentHistory.current).then((page) => {
      if (controller.signal.aborted) return
      preservePosition()
      setHistory((previous) => {
        if (!previous?.events.length) return page
        if (!page.events.length && !page.nextBefore) return previous
        if (pageSource(previous) !== pageSource(page)) return page
        return { events: mergeEntries([...previous.events, ...page.events]), nextBefore: previous.nextBefore }
      })
      setError("")
    }).catch((caught) => {
      const failure = controller.signal.reason ?? caught
      if (failure.name !== "AbortError") setError(failure.message)
    })
    return () => controller.abort()
  }, [id, kind, limit, refresh, retry, supported])

  useEffect(() => () => paging.current?.abort(), [])

  useLayoutEffect(() => {
    const node = list.current
    currentHistory.current = history
    if (follow.current) {
      node.scrollTop = node.scrollHeight
    } else if (readingAnchor.current?.entry.isConnected) {
      const { entry, offset } = readingAnchor.current
      node.scrollTop += entry.getBoundingClientRect().top - node.getBoundingClientRect().top - offset
    }
    readingAnchor.current = null
    setAtLatest(node.scrollHeight - node.scrollTop - node.clientHeight < latestThreshold)
  }, [history, historyError, loadingOlder])

  useLayoutEffect(() => {
    const node = list.current
    const observer = new ResizeObserver(() => {
      if (follow.current) node.scrollTop = node.scrollHeight
    })
    observer.observe(node)
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const node = list.current
    if (compact && follow.current && nextBefore && !loadingOlder && !historyError && node.scrollHeight <= node.clientHeight) {
      void loadOlder(nextBefore, false)
    }
  }, [compact, nextBefore, loadingOlder, historyError])

  async function loadOlder(before, pause = true) {
    if (!before) return
    if (pause) follow.current = false
    if (paging.current) return
    const controller = new AbortController()
    paging.current = controller
    setLoadingOlder(true)
    setHistoryError("")
    try {
      const page = await loadTranscript(kind, id, limit, controller, before)
      if (controller.signal.aborted) return
      preservePosition()
      setHistory((previous) => previous.nextBefore === before ? {
        events: mergeEntries([...page.events, ...previous.events]),
        nextBefore: page.nextBefore === before ? null : page.nextBefore,
      } : previous)
    } catch (caught) {
      const failure = controller.signal.reason ?? caught
      if (failure.name !== "AbortError") setHistoryError(failure.message)
    } finally {
      if (controller.signal.reason?.name !== "AbortError") {
        paging.current = null
        setLoadingOlder(false)
      }
    }
  }

  function jumpToLatest() {
    follow.current = true
    setAtLatest(true)
    list.current.scrollTop = list.current.scrollHeight
  }

  function nearTop(node) {
    if (node.scrollTop <= earlierThreshold && !historyError) void loadOlder(nextBefore)
  }

  return <div className="transcript-pane">
    <div className="transcript-scroll" ref={list} tabIndex={0} aria-label={compact ? "Chat history" : "Chat transcript"}
      onWheel={(event) => {
        if (event.deltaY < 0 && -event.deltaY >= Math.abs(event.deltaX)) nearTop(event.currentTarget)
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (["ArrowUp", "PageUp", "Home"].includes(event.key)) nearTop(event.currentTarget)
        if (event.key === "End") {
          event.preventDefault()
          jumpToLatest()
        }
      }}
      onScroll={(event) => {
        const node = event.currentTarget
        const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < latestThreshold
        follow.current = atEnd
        setAtLatest(atEnd)
        if (!atEnd) nearTop(node)
      }}>
      <div className="transcript-flow" ref={content}>
        {nextBefore && <Button className="transcript-earlier" variant="outline" size="sm"
          disabled={loadingOlder} onClick={() => void loadOlder(nextBefore)}>
          {loadingOlder ? "Loading earlier messages…" : historyError ? "Retry earlier messages" : "Load earlier messages"}
        </Button>}
        {historyError && <p className="transcript-note" role="status">{historyError}</p>}
        {events.map((event) => <TranscriptEntry key={event.id} event={event} name={name} compact={compact} />)}
        {!events.length && chat.preview && <TranscriptEntry name={kind === "dot" ? "Cached message" : name} compact={compact}
          event={{ role: "assistant", text: chat.preview, at: chat.previewAt }} />}
        {!events.length && !chat.preview && <p className="transcript-note">
          {!supported ? `Open in ${name} to read this chat.` : history ? "No local messages are available." : error ? "" : "Loading messages…"}
        </p>}
        {error && <div className="transcript-error" role="status">{error}
          <Button variant="ghost" size="sm" onClick={() => setRetry((value) => value + 1)}>Retry</Button>
        </div>}
      </div>
    </div>
    {!atLatest && <Button variant="outline" size="sm" className="transcript-latest" onClick={jumpToLatest}>
      <ArrowDown size={13} aria-hidden /> Latest
    </Button>}
  </div>
}

function SourceLink({ chat, name }) {
  const opensInBrowser = chat.kind === "dot"
  return <a className="column-source-link" href={chat.href} aria-label={`Open in ${name}`} title={`Open in ${name}`}
    target={opensInBrowser ? "_blank" : undefined} rel={opensInBrowser ? "noreferrer" : undefined}>
    <ArrowUpRight size={16} aria-hidden />
  </a>
}

export function ChatDialog({ chat, name, now, version, onDismiss, trigger }) {
  const dialog = useRef(null)
  const close = useRef(null)
  useLayoutEffect(() => {
    const node = dialog.current
    node.showModal()
    close.current.focus()
    return () => {
      if (node.open) node.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [trigger])
  return <dialog ref={dialog} className="chat-dialog" aria-labelledby="chat-dialog-title"
    onCancel={(event) => { event.preventDefault(); onDismiss() }}
    onClick={(event) => { if (event.target === event.currentTarget) onDismiss() }}>
    <div className="chat-dialog-body">
      <header className="chat-dialog-header">
        <div>
          <ChatStatus chat={chat} name={name} now={now} />
          <h2 id="chat-dialog-title">{chat.title}</h2>
        </div>
        <SourceLink chat={chat} name={name} />
        <Button ref={close} variant="ghost" size="icon-sm" aria-label="Close chat" onClick={onDismiss}><X size={17} aria-hidden /></Button>
      </header>
      <Transcript chat={chat} name={name} version={version} />
    </div>
  </dialog>
}

export function ChatColumns({ chats, services, now, version, loading, error, markError, reload, filtered, renderHeader }) {
  const [range, setRange] = useState("today")
  const [limit, setLimit] = useState(columnsBatch)
  const [selected, setSelected] = useState(null)
  const board = useRef(null)
  const cutoff = range === "today" ? new Date(now).setHours(0, 0, 0, 0) : +now - (range === "recent" ? 5 * 60_000 : 7 * 86_400_000)
  const active = chats.filter(isActive)
  const recent = chats.filter((chat) => !isActive(chat) && (filtered || chat.updatedAt >= cutoff))
  const visible = [...active, ...recent]
  const lanes = visible.slice(0, limit)
  const selectedChat = selected && (chats.find((chat) => chatKey(chat) === chatKey(selected.chat)) ?? selected.chat)

  return <section className="columns-view" aria-label="Chat columns">
    <div className="columns-toolbar">
      <div className="columns-count">{visible.length} {visible.length === 1 ? "chat" : "chats"}
        {active.length > 0 && <span> · {active.length} active</span>}
      </div>
      {!filtered && <select aria-label="Activity timeframe" value={range} onChange={(event) => {
        setRange(event.target.value)
        setLimit(columnsBatch)
        if (board.current) board.current.scrollLeft = 0
      }}>
        {ranges.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>}
    </div>
    {error && <p className="error-message columns-error" role="status">{error} <button onClick={reload}>Retry</button></p>}
    {markError && <p className="error-message columns-error" role="status">{markError}</p>}
    {loading && !error && <p className="empty" role="status">Reading local chat history…</p>}
    {!loading && !lanes.length && <p className="empty">{filtered ? "No matching chats." : "No recent chats in this timeframe."}</p>}
    {lanes.length > 0 && <div ref={board} className="columns-board" tabIndex={0} aria-label="Scrollable chats">
      {lanes.map((chat) => {
        const name = services[chat.kind]
        const key = chatKey(chat)
        return <article className="chat-column" key={key} aria-label={chat.title} data-state={chat.state}>
          <header className="column-header">
            {renderHeader(chat, localTranscript(chat) ? (event) => setSelected({ chat, trigger: event.currentTarget }) : undefined)}
            <SourceLink chat={chat} name={name} />
          </header>
          <Transcript chat={chat} name={name} version={version} compact />
        </article>
      })}
      {visible.length > limit && <Button className="columns-more" variant="outline" size="sm"
        onClick={() => setLimit((value) => value + columnsBatch)}>Show more chats</Button>}
    </div>}
    {selectedChat && <ChatDialog key={chatKey(selectedChat)} chat={selectedChat} name={services[selectedChat.kind]} now={now}
      version={version} trigger={selected.trigger} onDismiss={() => setSelected(null)} />}
  </section>
}
