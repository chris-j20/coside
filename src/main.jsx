import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import {
  Bot, Check, ChevronDown, Clock, Cog, Flag, Folder, ListFilter, Pipette, RefreshCw, Search, Star, Upload, X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { claudeLink, importClaude } from "@/lib/claude-import.mjs"
import { formatActivityAge, groupChats } from "@/lib/recency.mjs"
import { applyTint, readTint, saveTint, tintContrast, tintPresets } from "@/lib/primary-tint.mjs"
import { ChatCalendar } from "./calendar"
import { ChatColumns, LayoutSwitch, useChatLayout } from "./columns"
import "./styles.css"

const canAllowDockBadge = window.isSecureContext && typeof navigator.setAppBadge === "function" && typeof Notification === "function"
const service = { codex: "Codex", dot: "Dot", code: "Claude Code", chat: "Claude Chat", cowork: "Cowork" }
const pageSize = 50
const dateTooltip = new Intl.DateTimeFormat("en-GB", {
  weekday: "short", day: "numeric", month: "short", year: "numeric",
  hour: "numeric", minute: "2-digit", hour12: true,
})
const chatKey = ({ kind, id }) => `${kind}:${id}`
const chatMarks = [
  { field: "starred", action: "star", Icon: Star },
  { field: "flagged", action: "flag", Icon: Flag },
]
const statusFilters = [
  { label: "Starred", empty: "No starred chats", includes: (chat) => chat.starred },
  { label: "Flagged", empty: "No flagged chats", includes: (chat) => chat.flagged },
  { label: "Unread", empty: "No unread chats", includes: (chat) => chat.unread },
]
const moreStatusFilters = [
  { label: "Active", empty: "No active chats", includes: (chat) => chat.state === "running" || chat.state === "waiting" },
  { label: "Scheduled", empty: "No scheduled chats", includes: (chat) => chat.scheduled },
  { label: "Headless", empty: "No headless chats", includes: (chat) => chat.headless },
]

function useFeed() {
  const [feed, setFeed] = useState(null)
  const [error, setError] = useState("")
  const [markError, setMarkError] = useState("")
  const [updating, setUpdating] = useState(false)
  const latest = useRef(0)

  async function load(manual = false) {
    const id = ++latest.current
    if (manual) setUpdating(true)
    try {
      const response = await fetch(manual ? "/api/chats?refresh=1" : "/api/chats", { signal: AbortSignal.timeout(4000) })
      if (!response.ok) throw new Error()
      const result = await response.json()
      if (id === latest.current) {
        setFeed(result)
        setError("")
      }
    } catch {
      if (id === latest.current) setError("Coside couldn’t reach the local chat feed.")
    } finally {
      if (manual) setUpdating(false)
    }
  }

  useEffect(() => {
    load()
    const id = setInterval(load, 5000)
    const onFocus = () => load()
    window.addEventListener("focus", onFocus)
    return () => {
      clearInterval(id)
      window.removeEventListener("focus", onFocus)
    }
  }, [])

  async function updateChat({ kind, id }, field, action, value) {
    setMarkError("")
    try {
      const body = JSON.stringify({ kind, id, [field]: value })
      const response = await fetch(`/api/${action}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: field === "flagNote" && body.length < 16_000,
        signal: AbortSignal.timeout(4000),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      // Discard a poll that started before the saved change.
      latest.current++
      setFeed((current) => current && {
        ...current,
        chats: current.chats.map((chat) => chat.kind === kind && chat.id === id
          ? { ...chat, [field]: result[field] }
          : chat),
      })
      return true
    } catch (error) {
      setMarkError(error.name === "Error" && error.message ? error.message : "Coside couldn’t save the change. Try again.")
      return false
    }
  }

  return {
    feed, error, markError, updating, load,
    setMark: (chat, { field, action }, selected) => updateChat(chat, field, action, selected),
    saveFlagNote: (chat, note) => updateChat(chat, "flagNote", "flag-note", note),
  }
}

function ChatMark({ chat, mark, setMark }) {
  const [saving, setSaving] = useState(false)
  const { field, action, Icon } = mark
  const selected = Boolean(chat[field])
  const label = action === "star" ? "Star" : "Flag"
  const hint = selected ? (action === "star" ? "Unstar chat" : "Unflag chat") : `${label} chat`

  return (
    <Button variant="ghost" size="icon-xs" className={`chat-mark ${field}`}
      aria-label={`${label} ${chat.title}`} aria-pressed={selected}
      aria-disabled={saving} title={hint}
      onClick={async () => {
        if (saving) return
        setSaving(true)
        await setMark(chat, mark, !selected)
        setSaving(false)
      }}>
      <Icon className="mark-symbol" strokeWidth={1.7} />
    </Button>
  )
}

function useFlagNote(chat, saveFlagNote) {
  const [draft, setDraft] = useState(null)
  const queued = useRef(null)
  const saving = useRef(false)
  const note = draft ?? chat.flagNote ?? ""

  async function flush() {
    if (saving.current) return
    saving.current = true
    while (queued.current !== null) {
      const next = queued.current
      queued.current = null
      const saved = await saveFlagNote(chat, next)
      if (queued.current !== null) continue
      if (saved) setDraft(null)
      else queued.current = next
      break
    }
    saving.current = false
  }

  function change(value) {
    setDraft(value)
    queued.current = value
    void flush()
  }

  return { note, change, flush }
}

function ChatRow({ chat, now, setMark, saveFlagNote, previouslyUnread, showPreview = true, onOpen }) {
  const { note, change, flush } = useFlagNote(chat, saveFlagNote)
  const [editingNote, setEditingNote] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const rowRef = useRef(null)
  const titleRef = useRef(null)
  const addNoteButton = useRef(null)
  const promptTimer = useRef(null)
  const focusPrompt = useRef(false)
  const focusEditor = useRef(false)
  const focusSavedNote = useRef(false)
  const showNote = Boolean(chat.flagged && (note || editingNote))
  const canAddNote = chat.flagged && !showNote
  const app = service[chat.kind]
  const opensInBrowser = chat.href.startsWith("https://")
  const status = chat.state === "running" ? "Running" :
    chat.state === "waiting" ? "Waiting" : chat.unread ? "Unread" :
      previouslyUnread ? "Read" : chat.scheduled ? "Scheduled" : ""
  const scheduledWhileRunning = chat.scheduled && chat.state === "running"
  const headlessLabel = "Headless Codex run"
  const botIcon = chat.headless && <span className="chat-status headless" aria-hidden title={headlessLabel}>
    <Bot size={12} />
  </span>
  const preview = showPreview && chat.preview
  const previewId = preview ? `preview-${chat.kind}-${chat.id}` : undefined
  const lastActivity = chat.activityAt ?? chat.updatedAt
  const activity = now && formatActivityAge(lastActivity, now)
  const timestamp = lastActivity ? dateTooltip.format(lastActivity) : undefined
  const titleHint = showPreview && chat.previewAt
    ? [timestamp, `Cached message from ${dateTooltip.format(chat.previewAt)}`].filter(Boolean).join("\n") : timestamp

  function showPrompt(delay = 0) {
    clearTimeout(promptTimer.current)
    if (!canAddNote) return
    if (delay) promptTimer.current = setTimeout(() => setPromptOpen(true), delay)
    else setPromptOpen(true)
  }

  function hidePrompt() {
    clearTimeout(promptTimer.current)
    focusPrompt.current = false
    setPromptOpen(false)
  }

  function editNote() {
    focusEditor.current = true
    setEditingNote(true)
    hidePrompt()
  }

  function leavePrompt() {
    clearTimeout(promptTimer.current)
    if (!canAddNote) return
    promptTimer.current = setTimeout(() => {
      if (!titleRef.current?.matches(":focus-visible") && !addNoteButton.current?.matches(":focus-visible")) hidePrompt()
    }, 180)
  }

  useEffect(() => {
    if (!chat.flagged) setEditingNote(false)
    if (!canAddNote) hidePrompt()
    else if (rowRef.current?.matches(":hover, :focus-within")) showPrompt(360)
    return () => clearTimeout(promptTimer.current)
  }, [canAddNote, chat.flagged])

  const statusLabel = `${status ? `, ${status.toLowerCase()}` : ""}${scheduledWhileRunning ? ", scheduled" : ""}${chat.headless ? `, ${headlessLabel}` : ""}`
  const titleProps = {
    ref: titleRef,
    className: "chat-title",
    "aria-describedby": previewId,
    title: canAddNote ? undefined : titleHint,
    onFocus: (event) => { if (event.currentTarget.matches(":focus-visible")) showPrompt() },
    onKeyDown: (event) => {
      if (!canAddNote || event.key !== "Tab" || event.shiftKey) return
      event.preventDefault()
      if (addNoteButton.current) addNoteButton.current.focus()
      else {
        focusPrompt.current = true
        showPrompt()
      }
    },
  }

  return (
    <Popover open={Boolean(canAddNote && promptOpen)} onOpenChange={hidePrompt}>
      <PopoverAnchor asChild>
        <div ref={rowRef} className="chat-item" data-chat-key={chatKey(chat)}
          onPointerEnter={(event) => { if (event.pointerType !== "touch") showPrompt(360) }}
          onPointerLeave={leavePrompt}>
          <div className="chat-row">
            {onOpen
              ? <button {...titleProps} type="button" aria-label={`Open “${chat.title}” transcript${statusLabel}`}
                  onClick={onOpen}>{chat.title}</button>
              : <a {...titleProps} href={chat.href} aria-label={`Open “${chat.title}” in ${app}${statusLabel}`}
                  target={opensInBrowser ? "_blank" : undefined}
                  rel={opensInBrowser ? "noreferrer" : undefined}>{chat.title}</a>}
            {chat.kind === "dot" && !status && <span className="chat-status dot-icon" aria-hidden />}
            {status && <span className={`chat-status ${status.toLowerCase()}`} aria-hidden
              title={status === "Read" ? "Read during this visit" : status}>
              {status === "Scheduled" && <Clock size={12} />}
            </span>}
            {!status && botIcon}
            {(scheduledWhileRunning || (status && botIcon)) && (
              <div className="chat-status-stack">
                {scheduledWhileRunning && <span className="chat-status scheduled" aria-hidden title="Scheduled">
                  <Clock size={12} />
                </span>}
                {botIcon}
              </div>
            )}
            {preview && <span className="chat-preview" id={previewId}>{preview}</span>}
            {showNote && (editingNote ? (
              <div className="flag-note flag-note-editor" data-note={note}>
                <Textarea rows={1} value={note} placeholder="Add a note…" aria-label={`Flag note for ${chat.title}`}
                  ref={(element) => {
                    if (!element || !focusEditor.current) return
                    focusEditor.current = false
                    element.focus()
                    element.setSelectionRange(element.value.length, element.value.length)
                  }}
                  onChange={(event) => change(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing ||
                        event.nativeEvent.keyCode === 229) return
                    event.preventDefault()
                    focusSavedNote.current = Boolean(note)
                    event.currentTarget.blur()
                  }}
                  onBlur={() => {
                    setEditingNote(false)
                    void flush()
                  }} />
              </div>
            ) : (
              <Button variant="ghost" className="flag-note flag-note-read"
                aria-label={`Edit flag note for ${chat.title}`} aria-description={note}
                ref={(element) => {
                  if (!element || !focusSavedNote.current) return
                  focusSavedNote.current = false
                  element.focus()
                }}
                onClick={editNote}>{note}</Button>
            ))}
            {(chat.project || chat.runs > 1 || activity) && (
              <span className="chat-meta">
                {chat.project && <>
                  <Folder className="chat-project-icon" size={11} aria-hidden />
                  <span className="chat-project">{chat.project}</span>
                </>}
                {chat.runs > 1 && <span className="chat-runs" title="Newest run opens">{chat.runs} runs</span>}
                {activity && <time className="chat-activity" dateTime={new Date(lastActivity).toISOString()}
                  title={timestamp}>{activity}</time>}
              </span>
            )}
          </div>
          <div className="chat-actions">
            {chatMarks.map((mark) => <ChatMark key={mark.field} chat={chat} mark={mark} setMark={setMark} />)}
          </div>
        </div>
      </PopoverAnchor>
      {canAddNote && (
        <PopoverContent align="end" collisionPadding={8} sideOffset={3} className="flag-note-prompt"
          aria-label="Flag note options"
          onPointerEnter={() => showPrompt()} onPointerLeave={leavePrompt}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={() => {
            if (document.activeElement === addNoteButton.current) titleRef.current?.focus()
          }}>
          {timestamp && <span>{timestamp}</span>}
          <Button variant="ghost" size="xs" className="add-flag-note"
            ref={(element) => {
              addNoteButton.current = element
              if (element && focusPrompt.current) {
                focusPrompt.current = false
                element.focus()
              }
            }}
            onClick={editNote}
            onKeyDown={(event) => {
              if (event.key !== "Tab") return
              event.preventDefault()
              const next = event.shiftKey ? titleRef.current : rowRef.current?.querySelector(".chat-mark")
              next?.focus()
              hidePrompt()
            }}>Add note</Button>
        </PopoverContent>
      )}
    </Popover>
  )
}

function useChatMotion(scroller, scope, feed) {
  const previous = useRef(null)

  useLayoutEffect(() => {
    const container = scroller.current
    if (!container) return
    const position = new Map()
    const last = previous.current
    const nodes = [...container.querySelectorAll("[data-chat-key]")]
    const order = [...container.querySelectorAll("[data-chat-key], .chat-heading")]
      .map((node) => node.dataset.chatKey ?? node.firstElementChild.textContent)
    // An expanding note changes row heights without moving chats between groups.
    const reordered = last?.container === container && last.scope === scope && last.feed !== feed
      && (order.length !== last.order.length || order.some((key, index) => key !== last.order[index]))
      && !matchMedia("(prefers-reduced-motion: reduce)").matches

    for (const node of nodes) {
      const key = node.dataset.chatKey
      const top = node.offsetTop
      position.set(key, top)
      const before = last?.position.get(key)
      if (reordered && before !== undefined && before !== top) {
        node.animate([
          { transform: `translateY(${before - top}px)` },
          { transform: "translateY(0)" },
        ], { duration: 260, easing: "cubic-bezier(.2,.75,.25,1)" })
      }
    }
    previous.current = { container, scope, feed, position, order }
  })
}

function Sources({ sources, load }) {
  const file = useRef(null)
  const [link, setLink] = useState("")
  const [title, setTitle] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)

  async function save(read) {
    setBusy(true)
    setNotice("")
    try {
      const rows = await read()
      if (!rows.length) throw new Error("This file has no Claude chats with a valid link and date.")
      const response = await fetch("/api/claude", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(rows),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      setNotice(`Saved ${result.count} ${result.count === 1 ? "chat" : "chats"}.`)
      await load()
      return true
    } catch (error) {
      setNotice(error instanceof SyntaxError ? "Choose a valid conversations.json file." : error.message)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="source-panel" id="sources" aria-label="Chat sources">
      <ul className="source-list">
        {sources?.map(({ name, count, detail }) => (
          <li key={name}><span>{name} <span className="source-count">{count}</span></span><span>{detail}</span></li>
        ))}
      </ul>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={(event) => {
        const selected = event.target.files?.[0]
        event.target.value = ""
        if (selected) void save(async () => importClaude(JSON.parse(await selected.text())))
      }} />
      <Button size="sm" disabled={busy} onClick={() => file.current.click()}>
        <Upload size={14} /> Import Claude export
      </Button>
      <form className="add-link" onSubmit={async (event) => {
        event.preventDefault()
        const session = claudeLink(link.trim())
        if (!session || !link.trim().startsWith("https://claude.ai/")) {
          setNotice("Paste a claude.ai chat or Cowork link.")
          return
        }
        if (await save(() => [{ ...session, title: title.trim(), updatedAt: Date.now() }])) {
          setLink("")
          setTitle("")
        }
      }}>
        <Input aria-label="Claude link" placeholder="Paste a Claude chat or Cowork link" value={link}
          onChange={(event) => setLink(event.target.value)} />
        {link && <Input aria-label="Chat title" placeholder="Title" required value={title}
          onChange={(event) => setTitle(event.target.value)} />}
        <Button variant="outline" size="sm" disabled={busy || !link.trim() || !title.trim()}>Add</Button>
      </form>
      {notice && <p className="source-notice" role="status">{notice}</p>}
    </section>
  )
}

const colorSchemes = [["system", "System"], ["light", "Light"], ["dark", "Dark"]]
const appearanceKey = "coside:appearance"

function useAppearance() {
  const [appearance, setAppearance] = useState(() => {
    try {
      const saved = localStorage.getItem(appearanceKey)
      if (colorSchemes.some(([value]) => value === saved)) return saved
    } catch {}
    return "system"
  })

  useLayoutEffect(() => {
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)")
    const themeColor = document.querySelector('meta[name="theme-color"]')
    function applyAppearance() {
      const dark = appearance === "dark" || (appearance === "system" && systemDark.matches)
      document.documentElement.classList.toggle("dark", dark)
      themeColor?.setAttribute("content", dark ? "#202020" : "#fafafa")
    }
    applyAppearance()
    window.webkit?.messageHandlers?.cosideAppearance?.postMessage(appearance)
    if (appearance !== "system") return
    systemDark.addEventListener("change", applyAppearance)
    return () => systemDark.removeEventListener("change", applyAppearance)
  }, [appearance])

  function changeAppearance(value) {
    setAppearance(value)
    try { localStorage.setItem(appearanceKey, value) } catch {}
  }
  return [appearance, changeAppearance]
}

function AppearanceSettings({ appearance, onAppearanceChange, tint, onTintChange, badgePermission, onAllowBadge }) {
  const [schemeMenuOpen, setSchemeMenuOpen] = useState(false)
  const customTint = !tintPresets.some(([, color]) => color === tint)
  const [, selectedScheme] = colorSchemes.find(([value]) => value === appearance)
  return <Popover onOpenChange={(open) => { if (!open) setSchemeMenuOpen(false) }}>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="icon-sm" aria-label="Settings" title="Settings"><Cog size={15} /></Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="appearance-popover" aria-label="Settings"
      onEscapeKeyDown={(event) => {
        if (!schemeMenuOpen) return
        event.preventDefault()
        setSchemeMenuOpen(false)
      }}>
      <h2>Appearance</h2>
      <div className="appearance-scheme">
        <span>Color scheme</span>
        <DropdownMenu modal={false} open={schemeMenuOpen} onOpenChange={setSchemeMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="justify-between text-foreground"
              aria-label={`Color scheme, ${selectedScheme}`}>
              {selectedScheme} <ChevronDown aria-hidden className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
            <DropdownMenuRadioGroup value={appearance} onValueChange={onAppearanceChange}>
              {colorSchemes.map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <fieldset>
        <legend>Primary tint</legend>
        <div className="tint-controls">
          {tintPresets.map(([name, color]) => <button key={color} type="button" className="tint-swatch"
            aria-label={name} title={name} aria-pressed={tint === color}
            style={{ "--swatch-fill": color, "--swatch-ink": tintContrast(color).foreground }}
            onClick={() => onTintChange(color)}>
            {tint === color && <Check size={16} strokeWidth={2.5} aria-hidden />}
          </button>)}
          <label className="tint-swatch" title="Custom primary tint" data-selected={customTint}
            style={customTint ? { "--swatch-fill": tint, "--swatch-ink": tintContrast(tint).foreground } : undefined}>
            <Input type="color" aria-label="Custom primary tint" value={tint}
              onChange={(event) => onTintChange(event.target.value)} />
            {customTint ? <Check size={16} strokeWidth={2.5} aria-hidden /> : <Pipette size={15} aria-hidden />}
          </label>
        </div>
      </fieldset>
      {canAllowDockBadge && badgePermission !== "granted" && <div className="dock-badge-permission">
        {badgePermission === "denied" ? <p>Allow Coside’s Dock badge in macOS Notifications settings.</p>
          : <Button type="button" variant="outline" size="sm" onClick={onAllowBadge}>Enable Dock badge</Button>}
      </div>}
    </PopoverContent>
  </Popover>
}

function App() {
  const { feed, error, markError, updating, load, setMark, saveFlagNote } = useFeed()
  const { wide, layout, chooseLayout } = useChatLayout()
  const [project, setProject] = useState("")
  const [projectSort, setProjectSort] = useState("last-active")
  const [search, setSearch] = useState("")
  const [chatFilter, setChatFilter] = useState(null)
  const [selectedSource, setSource] = useState("")
  const dotAvailable = feed?.sources.some(({ name }) => name === service.dot)
  const source = selectedSource === "dot" && !dotAvailable ? "" : selectedSource
  const [seenUnread, setSeenUnread] = useState(() => new Set())
  const [visible, setVisible] = useState(pageSize)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [appearance, changeAppearance] = useAppearance()
  const [tint, setTint] = useState(readTint)
  useLayoutEffect(() => applyTint(tint), [tint])
  const unreadCount = feed?.chats.filter((chat) => chat.unread).length
  const [badgePermission, setBadgePermission] = useState(() => canAllowDockBadge ? Notification.permission : null)
  useEffect(() => {
    if (unreadCount === undefined || typeof navigator.setAppBadge !== "function") return
    function updateBadge() {
      if (canAllowDockBadge) setBadgePermission(Notification.permission)
      void navigator.setAppBadge(unreadCount).catch(() => {})
    }
    updateBadge()
    window.addEventListener("focus", updateBadge)
    return () => window.removeEventListener("focus", updateBadge)
  }, [unreadCount, badgePermission])
  function allowBadge() {
    void Notification.requestPermission().then(setBadgePermission).catch(() => {})
  }
  function changeTint(color) {
    setTint(color)
    saveTint(color)
  }
  const searchField = useRef(null)
  const scroller = useRef(null)
  useChatMotion(scroller, JSON.stringify([project, source, search, chatFilter?.label, visible]), feed)
  const now = feed?.refreshedAt ? new Date(feed.refreshedAt) : new Date()

  useEffect(() => {
    function shortcut(event) {
      if (event.defaultPrevented || event.target?.closest?.("dialog[open]")) return
      const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(event.target?.tagName) || event.target?.isContentEditable
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" || event.key === "/" && !typing) {
        event.preventDefault()
        searchField.current?.focus()
      }
    }
    window.addEventListener("keydown", shortcut)
    return () => window.removeEventListener("keydown", shortcut)
  }, [])

  useEffect(() => {
    setVisible(pageSize)
    if (scroller.current) scroller.current.scrollTop = 0
  }, [project, source, search, chatFilter])

  const allChats = feed?.chats
  const projects = useMemo(() => {
    // The feed is already sorted by conversation activity, newest first.
    const names = [...new Set((allChats ?? []).map(({ project }) => project).filter(Boolean))]
    return projectSort === "alphabetical" ? names.sort((a, b) => a.localeCompare(b)) : names
  }, [allChats, projectSort])
  const query = search.trim().toLocaleLowerCase()
  const searchedChats = useMemo(() => (allChats ?? []).filter((chat) =>
    (!project || chat.project === project) &&
    (!query || `${chat.title} ${chat.project} ${service[chat.kind]}`.toLocaleLowerCase().includes(query))), [allChats, project, query])
  const matchingChats = useMemo(() => source ? searchedChats.filter((chat) => chat.kind === source) : searchedChats,
    [searchedChats, source])
  const unreadView = chatFilter?.label === "Unread"
  const moreFilter = [moreStatusFilters.includes(chatFilter) && chatFilter.label, service[source]].filter(Boolean).join(", ")
  const filterMenuLabel = moreFilter ? `More filters (${moreFilter})` : "More filters"

  useEffect(() => {
    if (!unreadView) return
    setSeenUnread((previous) => {
      const arriving = matchingChats.filter((chat) => chat.unread && !previous.has(chatKey(chat)))
      return arriving.length ? new Set([...previous, ...arriving.map(chatKey)]) : previous
    })
  }, [matchingChats, unreadView])

  function selectFilter(next) {
    setSeenUnread(new Set(next?.label === "Unread" ? matchingChats.filter((chat) => chat.unread).map(chatKey) : []))
    setChatFilter(next)
  }

  const chats = chatFilter ? matchingChats.filter((chat) =>
    chatFilter.includes(chat) || (unreadView && seenUnread.has(chatKey(chat)))) : matchingChats
  const groups = layout === "list" ? groupChats(chats, now) : []
  const viewProps = { chats, services: service, now, version: feed?.refreshedAt, loading: !feed, error, markError, reload: () => load(true) }
  const renderChat = (chat, onOpen, showPreview) => <ChatRow key={chatKey(chat)} chat={chat} now={now}
    setMark={setMark} saveFlagNote={saveFlagNote} previouslyUnread={unreadView && seenUnread.has(chatKey(chat))}
    onOpen={onOpen} showPreview={showPreview} />
  let remaining = visible

  return (
    <main className={layout === "list" ? "shell" : "shell shell-wide"} aria-label="Coside">
      <header className="top">
        <div className="brand">
          <svg className="brand-mark" viewBox="24 24 80 80" width={26} height={26} aria-hidden="true">
            <g transform="translate(128 0) scale(-1 1)">
              <path fill="currentColor" d="M27 48a10 10 0 0 1 8-10l33-7v65l-33-7a10 10 0 0 1-8-10z" />
              <path fill="#F97316" d="m77 31 16 5a10 10 0 0 1 8 10v35a10 10 0 0 1-8 10l-16 5z" />
            </g>
          </svg>
          Coside
        </div>
        <div className="top-actions">
          {wide && <LayoutSwitch layout={layout} chooseLayout={chooseLayout} />}
          <span className={`connection ${error ? "offline" : ""}`}><span className="status-dot" />{error ? "Offline" : "Local"}</span>
          <Button variant="ghost" size="icon-sm" className="refresh-button" title="Refresh chat list"
            aria-label="Refresh chat list" disabled={updating} onClick={() => load(true)}>
            <RefreshCw className={updating ? "spin" : ""} size={15} />
          </Button>
          <AppearanceSettings appearance={appearance} onAppearanceChange={changeAppearance}
            tint={tint} onTintChange={changeTint} badgePermission={badgePermission} onAllowBadge={allowBadge} />
        </div>
      </header>

      <div className="workspace">
        <div className="controls">
          <div className="search-tools">
            <div className="search">
              <Search size={16} aria-hidden />
              <Input ref={searchField} aria-label="Search chats" placeholder="Search chats…" value={search}
                onKeyDown={(event) => { if (event.key === "Escape") setSearch("") }}
                onChange={(event) => setSearch(event.target.value)} />
              {search
                ? <Button variant="ghost" size="icon-sm" aria-label="Clear search" onClick={() => { setSearch(""); searchField.current?.focus() }}><X size={14} /></Button>
                : <kbd aria-hidden>{/Mac/.test(navigator.platform) ? "⌘" : "Ctrl+"}K</kbd>}
            </div>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="project-trigger" data-filtered={Boolean(project)}
                  aria-label={`Filter by project, ${project || "all projects"}`}
                  title={project ? `Filter by project (${project})` : "Filter by project"}>
                  <Folder size={16} aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="project-menu" align="end" collisionPadding={8} aria-label="Project filter">
                <DropdownMenuRadioGroup className="project-sort" value={projectSort} onValueChange={setProjectSort}
                  aria-label="Sort projects">
                  <DropdownMenuRadioItem value="last-active" onSelect={(event) => event.preventDefault()}>
                    Last active
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="alphabetical" onSelect={(event) => event.preventDefault()}>
                    Alphabetical
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuRadioGroup value={project ? `project:${project}` : "all"} aria-label="Projects"
                  onValueChange={(value) => setProject(value === "all" ? "" : value.slice(8))}>
                  <DropdownMenuRadioItem value="all">All projects</DropdownMenuRadioItem>
                  {projects.map((name) => (
                    <DropdownMenuRadioItem key={name} value={`project:${name}`}>
                      <span className="project-name">{name}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="status-filters" role="group" aria-label="Chat status">
            {statusFilters.map((filter) => (
              <Button key={filter.label} variant={chatFilter === filter ? "secondary" : "outline"} size="sm"
                className="status-chip" aria-pressed={chatFilter === filter}
                onClick={() => selectFilter(chatFilter === filter ? null : filter)}>
                {filter.label} <span className="chip-count">{matchingChats.filter(filter.includes).length}</span>
              </Button>
            ))}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant={moreFilter ? "secondary" : "outline"} size="sm"
                  className="status-chip status-filter-trigger" data-filtered={Boolean(moreFilter)}
                  aria-label={filterMenuLabel} title={filterMenuLabel}>
                  <ListFilter className="size-3.5" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="status-menu" align="end" collisionPadding={8}>
                <DropdownMenuRadioGroup value={chatFilter?.label ?? ""}
                  onValueChange={(value) => selectFilter(moreStatusFilters.find(({ label }) => label === value) ?? null)}>
                  <DropdownMenuRadioItem value="">Any status</DropdownMenuRadioItem>
                  {moreStatusFilters.map((filter) => (
                    <DropdownMenuRadioItem key={filter.label} value={filter.label}>
                      {filter.label} <span className="chip-count">{matchingChats.filter(filter.includes).length}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="source-trigger" data-filtered={Boolean(source)}>
                    Source {source && <span className="source-value">{service[source]}</span>}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="status-menu" sideOffset={-6} collisionPadding={8}>
                    <DropdownMenuRadioGroup value={source} onValueChange={setSource} aria-label="Source">
                      <DropdownMenuRadioItem value="">Any source</DropdownMenuRadioItem>
                      {Object.entries(service).filter(([kind]) => kind !== "dot" || dotAvailable).map(([kind, name]) => (
                        <DropdownMenuRadioItem key={kind} value={kind}>
                          {kind === "dot" ? <span><span className="dot-icon" aria-hidden />{name}</span> : name}
                          <span className="chip-count">{searchedChats.filter((chat) => chat.kind === kind).length}</span>
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {layout === "calendar" ? <ChatCalendar {...viewProps} />
        : layout === "columns" ? <ChatColumns {...viewProps}
          filtered={Boolean(query || project || source || chatFilter)}
          renderHeader={(chat, onOpen) => renderChat(chat, onOpen, false)} />
        : <section ref={scroller} className="feed" aria-label="Chat list" tabIndex={0}>
          {error && <p className="error-message" role="status">{error} <button onClick={() => load(true)}>Retry</button></p>}
          {markError && <p className="error-message" role="status">{markError}</p>}
          {!feed && !error && <div className="empty" role="status">Reading local chat history…</div>}
          {feed && chats.length === 0 && <div className="empty">
            <ListFilter size={22} aria-hidden />
            <p>{query || project || source ? "No matching chats" : chatFilter?.empty ?? "No chats yet"}</p>
            {(query || project || source || chatFilter) && <Button variant="ghost" size="sm"
              onClick={() => { setSearch(""); setProject(""); setSource(""); selectFilter(null) }}>Clear filters</Button>}
          </div>}
          {groups.flatMap(({ label, relative, rows: group }) => {
            const rows = group.slice(0, Math.max(0, remaining))
            remaining -= rows.length
            if (!rows.length) return []
            return [
              <h2 className="chat-heading" key={label} aria-label={relative ? `${label}, ${relative}` : undefined}>
                <span>{label}</span>
                {relative && <span className="date-relative">{relative}</span>}
              </h2>,
              ...rows.map((chat) => renderChat(chat)),
            ]
          })}
          {chats.length > visible && <Button variant="ghost" className="show-more" onClick={() => setVisible(visible + pageSize)}>Show more chats</Button>}
        </section>}
      </div>

      {sourcesOpen && <Sources sources={feed?.sources} load={load} />}
      <footer className="footer">
        <span>{feed ? `${chats.length} ${chats.length === 1 ? "chat" : "chats"}` : ""}</span>
        <Button variant="ghost" size="sm" aria-expanded={sourcesOpen} aria-controls={sourcesOpen ? "sources" : undefined}
          onClick={() => setSourcesOpen(!sourcesOpen)}>Sources <ChevronDown size={13} className={sourcesOpen ? "open-chevron" : ""} /></Button>
      </footer>
    </main>
  )
}

createRoot(document.getElementById("root")).render(<App />)
