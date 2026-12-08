import { useEffect, useMemo, useRef, useState } from "react"
import { RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { freshQuota, quotaSeries, tokenBuckets, usageGap, usageProviders, usageTicks } from "@/lib/usage.mjs"

const labels = { codex: "Codex", claude: "Claude" }
const ranges = [[1, "1h"], [6, "6h"], [24, "24h"], [168, "7d"], [720, "30d"]]
const metrics = [["quota", "Quota"], ["tokens", "Tokens"]]
const quotaWindows = [["session", "Session"], ["weekly", "Weekly"]]
const providerOptions = [["both", "Both"], ...Object.entries(labels)]
const exact = new Intl.NumberFormat()
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 })
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 })
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })
const dateTime = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
const formatRemaining = (quota) => quota ? percent.format(1 - quota.percent / 100) : "Unavailable"
const hour = 3_600_000

function useUsage(hours, retry) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let disposed = false
    let timer, request
    async function load() {
      request = new AbortController()
      const timeout = setTimeout(() => request.abort(), 15_000)
      const end = Date.now()
      try {
        const response = await fetch(`/api/usage?start=${end - hours * hour}&end=${end}`, { signal: request.signal })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (!disposed) setResult({ hours, retry, end, data })
      } catch {
        if (!disposed) setResult((previous) => ({ ...(previous?.hours === hours && previous), hours, retry, error: true }))
      } finally {
        clearTimeout(timeout)
        if (!disposed) timer = setTimeout(load, 30_000)
      }
    }
    void load()
    return () => { disposed = true; request?.abort(); clearTimeout(timer) }
  }, [hours, retry])
  return result?.hours === hours ? result : null
}

function Selector({ label, options, value, onChange }) {
  return <div className="layout-switch" role="group" aria-label={label}>
    {options.map(([key, name]) => <Button key={key} variant="ghost" size="sm" type="button" aria-pressed={key === value}
      onClick={() => onChange(key)}>{name}</Button>)}
  </div>
}

function closestIndex(points, at) {
  let left = 0, right = points.length - 1
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (at - points[middle].at > points[middle + 1].at - at) left = middle + 1
    else right = middle
  }
  return left
}

function stepPath(segment, x, y) {
  const first = segment[0]
  const commands = [`M ${x(first.at).toFixed(2)} ${y(first.remaining).toFixed(2)}`]
  let remaining = first.remaining
  for (const point of segment.slice(1)) {
    if (point.remaining === remaining) continue
    commands.push(`H ${x(point.at).toFixed(2)} V ${y(point.remaining).toFixed(2)}`)
    remaining = point.remaining
  }
  commands.push(`H ${x(segment.at(-1).at).toFixed(2)}`)
  return commands.join(" ")
}

function UsageGraph({ samples, start, end, hours, providers, window, isQuota, loading, unavailable }) {
  const plot = useRef(null)
  const [width, setWidth] = useState(720)
  const [cursor, setCursor] = useState(null)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(320, Math.floor(entry.contentRect.width))))
    observer.observe(plot.current)
    return () => observer.disconnect()
  }, [])

  const interval = hours <= 6 ? 5 : hours <= 24 ? 30 : hours <= 168 ? 120 : 720
  const visible = useMemo(() => samples.filter((sample) => sample.at >= start && sample.at < end), [samples, start, end])
  const series = useMemo(() => isQuota ? providers.map((provider) => quotaSeries(visible, provider, window)) : [], [visible, providers, window, isQuota])
  const buckets = useMemo(() => isQuota ? [] : tokenBuckets(samples, start, end, interval), [samples, start, end, interval, isQuota])
  const points = isQuota ? visible : buckets
  const ticks = useMemo(() => usageTicks(start, end, hours), [start, end, hours])
  const peak = Math.max(1, ...buckets.map((bucket) => providers.reduce((sum, provider) => sum + (bucket[provider] ?? 0), 0)))
  const tokenScale = Math.max(1, 10 ** Math.floor(Math.log10(peak / 4)))
  const max = isQuota ? 100 : Math.ceil(peak / (4 * tokenScale)) * 4 * tokenScale
  const hasGraph = isQuota ? series.some(({ segments }) => segments.length) : buckets.some((bucket) => providers.some((provider) => bucket[provider] !== null))
  const selected = cursor === null ? points.at(-1) : points[closestIndex(points, cursor)]
  const left = 50, right = width - 20, top = 14, bottom = 198
  const x = (at) => left + (at - start) / (end - start) * (right - left)
  const y = (value) => bottom - value / max * (bottom - top)

  function handleKey(event) {
    const index = points.indexOf(selected)
    const next = { ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(points.length - 1, index + 1), Home: 0, End: points.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    setCursor(points[next]?.at ?? null)
  }

  return <>
    <div ref={plot} className="usage-plot" role="group" aria-label="Usage graph. Use the arrow keys to inspect samples."
      tabIndex={hasGraph ? 0 : undefined} onKeyDown={handleKey} onPointerLeave={() => setCursor(null)}
      onPointerMove={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const fraction = Math.max(0, Math.min(1, ((event.clientX - bounds.left) / bounds.width * width - left) / (right - left)))
        const at = start + fraction * (end - start)
        setCursor(isQuota ? at : buckets.findLast((bucket) => bucket.at <= at)?.at ?? null)
      }}>
      <svg viewBox={`0 0 ${width} 226`} role="img" aria-label={isQuota ? `${window === "weekly" ? "Weekly" : "Session"} allowance remaining over time` : "Observed token activity over time"}>
        {[0, .25, .5, .75, 1].map((fraction) => <g key={fraction}>
          <line className="usage-gridline" x1={left} x2={right} y1={y(fraction * max)} y2={y(fraction * max)} />
          <text className="usage-axis" x={left - 8} y={y(fraction * max) + 4} textAnchor="end">
            {isQuota ? percent.format(fraction) : compact.format(fraction * max)}
          </text>
        </g>)}
        {ticks.map((at) => <g key={at}>
          <line className="usage-gridline usage-grid-time" x1={x(at)} x2={x(at)} y1={top} y2={bottom} />
          <text className="usage-axis" x={Math.max(left + 14, Math.min(right - 16, x(at)))} y={220} textAnchor="middle">
            {(hours <= 24 ? clock : date).format(at)}
          </text>
        </g>)}
        {series.map(({ provider, segments, increases }) => <g key={provider} data-provider={provider}>
          {segments.map((segment) => {
            const first = segment[0]
            if (segment.length === 1) return <circle className="usage-point" key={first.at} cx={x(first.at)} cy={y(first.remaining)} r="3" />
            return <path className="usage-line" key={first.at} d={stepPath(segment, x, y)} />
          })}
          {increases.map((point) => <circle key={point.at} className="usage-reset-point" cx={x(point.at)} cy={y(point.remaining)} r="3.5">
            <title>{`${labels[provider]} allowance increased · ${dateTime.format(point.at)}`}</title>
          </circle>)}
        </g>)}
        {buckets.map((bucket) => {
          let total = 0
          return <g key={bucket.at}>{providers.map((provider) => {
            const amount = bucket[provider]
            if (!amount) return null
            const base = total
            total += amount
            return <rect className="usage-point" key={provider} data-provider={provider} x={x(bucket.at) + 1} y={y(total)}
              width={Math.max(1, x(bucket.end) - x(bucket.at) - 2)} height={y(base) - y(total)} />
          })}</g>
        })}
        {hasGraph && cursor !== null && selected && <line className="usage-cursor" x1={x(selected.at)} x2={x(selected.at)} y1={top} y2={bottom} />}
      </svg>
      {!hasGraph && <div className="usage-no-data" role="status">{loading ? "Reading usage history…" : unavailable || (isQuota
        ? `No ${window} quota samples in this range.` : "Token activity needs two consecutive captures.")}</div>}
    </div>
    {hasGraph && selected && <div className="usage-readout" aria-live="polite">
      <time dateTime={new Date(selected.at).toISOString()}>{dateTime.format(selected.at)}</time>
      {providers.map((provider) => <span key={provider} data-provider={provider}>
        <i aria-hidden />{labels[provider]} <strong>{isQuota ? formatRemaining(freshQuota(selected, provider, window))
          : selected[provider] === null ? "Unavailable" : `${exact.format(selected[provider])} tokens`}</strong>
      </span>)}
    </div>}
    <p className="usage-caption">{isQuota ? "Gaps show missing or stale snapshots. Circles mark observed increases in allowance."
      : `Observed increases per ${interval < 60 ? `${interval} minutes` : `${interval / 60} hours`}. Gaps and counter corrections are excluded.`}</p>
  </>
}

const noSamples = []

export function UsageView() {
  const [hours, setHours] = useState(6)
  const [provider, setProvider] = useState("both")
  const [metric, setMetric] = useState("quota")
  const [window, setWindow] = useState("weekly")
  const [retry, setRetry] = useState(0)
  const result = useUsage(hours, retry)
  const data = result?.data
  const end = result?.end ?? Date.now()
  const start = end - hours * hour
  const samples = data?.samples ?? noSamples
  const latest = samples.at(-1)
  const isQuota = metric === "quota"
  const providers = useMemo(() => provider === "both" ? usageProviders : [provider], [provider])
  const status = data?.captureError ? "Capture couldn’t be saved"
    : data?.source === "missing" ? "CodexBar unavailable"
    : !data ? ""
    : !data.lastCapturedAt ? "Waiting for captures"
    : end - data.lastCapturedAt > usageGap ? "Capture paused"
    : data.source === "external" ? "External recorder" : "Recording locally"
  const unavailable = result?.error && !data ? "Usage history couldn’t be loaded."
    : data?.source === "missing" ? "Install CodexBar to start recording usage."
    : data?.source === "external" && !data.firstCapturedAt ? "The configured history folder has no usage snapshots."
    : null

  return <section className="usage-view" aria-label="Usage">
    <header className="usage-header">
      <h2>Usage</h2>
      <div className="usage-header-actions">
        {status && <span>{status}</span>}
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Refresh usage" title="Refresh usage history"
          disabled={Boolean(result && result.retry !== retry)} onClick={() => setRetry(retry + 1)}><RefreshCw size={15} /></Button>
      </div>
    </header>

    <div className="usage-toolbar">
      <Selector label="Metric" options={metrics} value={metric} onChange={setMetric} />
      <Selector label="Provider" options={providerOptions} value={provider} onChange={setProvider} />
      <Selector label="Time range" options={ranges} value={hours} onChange={setHours} />
    </div>
    {result?.error && <p className="error-message" role="status">{data ? "Refresh failed. Showing the last loaded history." : "Usage history couldn’t be loaded."} <button onClick={() => setRetry(retry + 1)}>Retry</button></p>}

    <figure className="usage-chart" aria-labelledby="usage-chart-title">
      <figcaption className="usage-chart-heading">
        <h3 id="usage-chart-title">{isQuota ? "Allowance remaining" : "Token activity"}</h3>
        {isQuota && <Selector label="Quota window" options={quotaWindows} value={window} onChange={setWindow} />}
      </figcaption>
      <div className="usage-legend" aria-label="Providers">
        {providers.map((value) => <span key={value} data-provider={value}><i aria-hidden />{labels[value]}</span>)}
      </div>
      <UsageGraph key={`${hours}-${provider}-${metric}-${window}`} {...{ samples, start, end, hours, providers, window, isQuota, unavailable }} loading={!result} />
    </figure>

    {latest && <div className="usage-current" aria-label="Latest allowances">
      {providers.map((value) => {
        const session = freshQuota(latest, value, "session", end)
        const weekly = freshQuota(latest, value, "weekly", end)
        return <section className="usage-provider" key={value} data-provider={value} aria-label={`${labels[value]} allowance`}>
          <h3><i aria-hidden />{labels[value]}</h3>
          <dl>{[["Session", session], ["Weekly", weekly]].map(([label, quota]) => <div key={label}>
            <dt>{label}</dt>
            <dd>{formatRemaining(quota)}{quota && " left"}</dd>
            {quota?.resetsAt && <dd className="usage-reset">Resets {dateTime.format(quota.resetsAt)}</dd>}
          </div>)}</dl>
        </section>
      })}
    </div>}
    {data?.lastCapturedAt && <p className="usage-caption">Last capture {dateTime.format(data.lastCapturedAt)}
      {data.warnings > 0 && ` · ${exact.format(data.warnings)} unreadable ${data.warnings === 1 ? "record" : "records"} skipped`}</p>}
  </section>
}
