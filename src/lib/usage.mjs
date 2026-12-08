export const usageProviders = ["codex", "claude"]
export const usageGap = 3 * 60_000

export function freshQuota(sample, provider, window, at = sample?.at) {
  const quota = sample?.providers[provider].windows[window]
  return quota && Math.abs(at - quota.measuredAt) <= usageGap ? quota : null
}

export function quotaSeries(samples, provider, window) {
  const segments = []
  const increases = []
  let previous = null
  for (const sample of samples) {
    const quota = freshQuota(sample, provider, window)
    if (!quota) { previous = null; continue }
    const point = { at: sample.at, remaining: 100 - quota.percent, account: sample.providers[provider].account }
    if (!previous || point.at - previous.at > usageGap || point.account !== previous.account) segments.push([])
    else if (point.remaining > previous.remaining) increases.push(point)
    segments.at(-1).push(point)
    previous = point
  }
  return { provider, segments, increases }
}

export function tokenBuckets(samples, start, end, minutes) {
  const size = minutes * 60_000
  const first = Math.floor(start / size) * size
  const buckets = Array.from({ length: Math.ceil((end - first) / size) }, (_, index) => ({
    at: Math.max(start, first + index * size),
    end: Math.min(end, first + (index + 1) * size),
    codex: null,
    claude: null,
  }))
  for (let index = 1; index < samples.length; index++) {
    const sample = samples[index]
    const previous = samples[index - 1]
    if (sample.at < start || sample.at >= end || sample.at - previous.at > usageGap) continue
    const bucket = buckets[Math.floor((sample.at - first) / size)]
    for (const provider of usageProviders) {
      const before = previous.providers[provider].dailyTokens
      const after = sample.providers[provider].dailyTokens
      if (!before || !after) continue
      const baseline = new Map(before.map(({ date, totalTokens }) => [date, totalTokens]))
      const latestDay = [...baseline.keys()].sort().at(-1)
      const changes = after.map(({ date, totalTokens }) => baseline.has(date) ? totalTokens - baseline.get(date) : date > latestDay ? totalTokens : -1)
      if (changes.some((change) => change < 0)) continue
      bucket[provider] = (bucket[provider] ?? 0) + changes.reduce((sum, change) => sum + change, 0)
    }
  }
  return buckets
}

export function usageTicks(start, end, hours) {
  const ticks = []
  const time = new Date(start)
  if (hours <= 24) {
    const step = hours === 1 ? 15 : 60
    time.setMinutes(0, 0, 0)
    for (let at = time.getTime(); at < end; at += step * 60_000) {
      if (at >= start && (hours < 24 || new Date(at).getHours() % 4 === 0)) ticks.push(at)
    }
  } else {
    time.setHours(0, 0, 0, 0)
    time.setDate(time.getDate() + 1)
    const step = hours <= 168 ? 1 : 5
    for (; time < end; time.setDate(time.getDate() + step)) ticks.push(time.getTime())
  }
  return ticks
}
