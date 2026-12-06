const hourLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", hour12: true })
const weekdayLabel = new Intl.DateTimeFormat("en-GB", { weekday: "long" })
const dayLabel = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
const relativeLabel = new Intl.RelativeTimeFormat("en-GB")
const relativeUnits = [["year", 365], ["month", 30], ["week", 7], ["day", 1]]

export function midnight(now, offset = 0) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime()
}

export function formatActivityAge(timestamp, now) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ""
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000)
  if (minutes === 0) return "Just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

export function groupChats(chats, now) {
  const active = []
  const hours = new Map()
  const previousDay = []
  const days = new Map()
  const undated = []
  const today = midnight(now)
  const yesterday = midnight(now, -1)
  const weekStart = midnight(now, -((now.getDay() + 6) % 7))

  for (const chat of chats) {
    const date = new Date(chat.updatedAt ?? NaN)
    if (chat.state === "running" || chat.state === "waiting") {
      active.push(chat)
    } else if (Number.isNaN(date.getTime())) {
      undated.push(chat)
    } else if (date >= today) {
      const hour = date.getHours()
      if (!hours.has(hour)) hours.set(hour, [])
      hours.get(hour).push(chat)
    } else if (date >= yesterday) {
      previousDay.push(chat)
    } else {
      const day = midnight(date)
      if (!days.has(day)) days.set(day, [])
      days.get(day).push(chat)
    }
  }

  const byHour = [...hours].sort(([a], [b]) => b - a).map(([hour, rows]) => {
    const label = hourLabel.format(new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour))
    return { label, rows }
  })
  const byDate = [...days].sort(([a], [b]) => b - a).map(([day, rows]) => {
    const date = new Date(day)
    const parts = Object.fromEntries(dayLabel.formatToParts(date).map(({ type, value }) => [type, value]))
    const year = date.getFullYear() === now.getFullYear() ? "" : ` ${parts.year}`
    const label = day >= weekStart ? weekdayLabel.format(date) : `${parts.weekday}, ${parts.day} ${parts.month}${year}`
    const daysAgo = Math.round((today - day) / 86_400_000)
    const [unit, length] = relativeUnits.find(([, size]) => daysAgo >= size)
    return { label, relative: relativeLabel.format(-Math.floor(daysAgo / length), unit), rows }
  })
  return [
    { label: "Active", rows: active },
    ...byHour,
    { label: "Yesterday", rows: previousDay },
    ...byDate,
    { label: "Unknown date", rows: undated },
  ]
}
