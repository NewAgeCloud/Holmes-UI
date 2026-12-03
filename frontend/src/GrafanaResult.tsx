import { useState } from 'react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ArrowUpRight, ChartNoAxesCombined, ExternalLink, FileJson2 } from 'lucide-react'

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type Props = { toolName: string; result: unknown }

type Series = { label: string; samples: { time: number; value: number }[] }
type Alert = { state: string; labels: Record<string, unknown>; annotations: Record<string, unknown>; startsAt?: string }
type LogLine = { time: string; text: string; level: string }

const palette = ['#85e3bc', '#efb96b', '#82a8ff', '#e98282', '#bd9cff', '#6fd4dc']

function parseResult(input: unknown): JsonValue {
  if (typeof input === 'string') {
    try {
      return parseResult(JSON.parse(input) as unknown)
    } catch {
      return input
    }
  }
  if (Array.isArray(input)) return input.map((item) => parseResult(item))
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, parseResult(value)])) as JsonValue
  }
  return input as JsonValue
}

function records(value: JsonValue): Record<string, JsonValue>[] {
  if (Array.isArray(value)) return value.flatMap((item) => records(item))
  if (!value || typeof value !== 'object') return []
  const own = value as Record<string, JsonValue>
  return [own, ...Object.values(own).flatMap((item) => records(item))]
}

function extractAlerts(root: JsonValue): Alert[] {
  return records(root).flatMap((item) => {
    const labels = item.labels
    const annotations = item.annotations
    const state = item.state ?? item.status ?? item.alertstate
    if (!labels || typeof labels !== 'object' || !state) return []
    return [{
      state: String(state).toLowerCase(),
      labels: labels as Record<string, unknown>,
      annotations: annotations && typeof annotations === 'object' ? annotations as Record<string, unknown> : {},
      startsAt: typeof item.startsAt === 'string' ? item.startsAt : typeof item.activeAt === 'string' ? item.activeAt : undefined,
    }]
  })
}

function extractSeries(root: JsonValue): Series[] {
  return records(root).flatMap((item) => {
    if (!Array.isArray(item.values)) return []
    const metric = item.metric && typeof item.metric === 'object' ? item.metric as Record<string, JsonValue> : {}
    const samples = item.values.flatMap((entry) => {
      if (!Array.isArray(entry) || entry.length < 2) return []
      const time = Number(entry[0])
      const value = Number(entry[1])
      return Number.isFinite(time) && Number.isFinite(value) ? [{ time: time * 1000, value }] : []
    })
    if (!samples.length) return []
    const name = typeof metric.__name__ === 'string' ? metric.__name__ : ''
    const labels = Object.entries(metric).filter(([key]) => key !== '__name__').map(([key, value]) => `${key}="${String(value)}"`).join(',')
    return [{ label: name || (labels ? `{${labels}}` : 'series'), samples }]
  })
}

function extractLogs(root: JsonValue): LogLine[] {
  return records(root).flatMap((item) => {
    if (!Array.isArray(item.values)) return []
    return item.values.flatMap((entry) => {
      if (!Array.isArray(entry) || entry.length < 2) return []
      const text = String(entry[1])
      const level = /\b(error|fatal|critical)\b/i.test(text) ? 'ERROR' : /\b(warn|warning)\b/i.test(text) ? 'WARN' : /\b(info)\b/i.test(text) ? 'INFO' : 'LOG'
      const rawTime = Number(entry[0])
      return [{ time: Number.isFinite(rawTime) ? new Date(rawTime > 1e12 ? rawTime / 1e6 : rawTime * 1000).toLocaleTimeString() : '', text, level }]
    })
  })
}

function findString(root: JsonValue, keys: string[]): string | undefined {
  for (const record of records(root)) {
    for (const key of keys) {
      if (typeof record[key] === 'string') return record[key] as string
    }
  }
  return undefined
}

function extractImage(root: JsonValue): string | undefined {
  const image = records(root).find((item) => {
    const mime = item.mimeType ?? item.mime_type
    return (item.type === 'image' || (typeof mime === 'string' && mime.startsWith('image/'))) && typeof item.data === 'string'
  })
  if (image && typeof image.data === 'string') {
    const mime = typeof image.mimeType === 'string' ? image.mimeType : typeof image.mime_type === 'string' ? image.mime_type : 'image/png'
    return image.data.startsWith('data:') ? image.data : `data:${mime};base64,${image.data}`
  }
  const url = findString(root, ['imageUrl', 'image_url', 'renderedImageUrl'])
  if (url?.startsWith('http')) return url
  const base64 = findString(root, ['imageBase64', 'image_base64'])
  return base64 ? (base64.startsWith('data:') ? base64 : `data:image/png;base64,${base64}`) : undefined
}

function AlertCards({ alerts }: { alerts: Alert[] }) {
  return <div className="alert-list">{alerts.map((alert, index) => {
    const tone = /firing|alerting|error|critical/.test(alert.state) ? 'danger' : /pending|no_data/.test(alert.state) ? 'warning' : 'success'
    const keys = ['alertname', 'severity', 'namespace', 'pod']
    return <article className={`alert-card ${tone}`} key={`${String(alert.labels.alertname ?? 'alert')}-${index}`}>
      <div className="alert-card-top"><span className="alert-state"><i />{alert.state}</span><span className="mono muted">{alert.startsAt ? new Date(alert.startsAt).toLocaleString() : 'Grafana alert'}</span></div>
      <h4>{String(alert.labels.alertname ?? 'Alerte')}</h4>
      <div className="alert-labels">{keys.filter((key) => alert.labels[key] !== undefined).map((key) => <span key={key}><b>{key}</b> {String(alert.labels[key])}</span>)}</div>
      {Boolean(alert.annotations.summary) && <p className="alert-summary">{String(alert.annotations.summary)}</p>}
      {Boolean(alert.annotations.description) && <p className="alert-description">{String(alert.annotations.description)}</p>}
    </article>
  })}</div>
}

function MetricChart({ series }: { series: Series[] }) {
  const times = [...new Set(series.flatMap((item) => item.samples.map((sample) => sample.time)))].sort((a, b) => a - b)
  const data = times.map((time) => {
    const row: Record<string, number> = { time }
    for (const item of series) {
      const sample = item.samples.find((candidate) => candidate.time === time)
      if (sample) row[item.label] = sample.value
    }
    return row
  })
  return <div className="metric-chart">
    <div className="chart-caption"><ChartNoAxesCombined size={15} />{series.length} série{series.length > 1 ? 's' : ''}<span>·</span>{data.length} points</div>
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
        <CartesianGrid stroke="#2b383c" strokeDasharray="3 5" vertical={false} />
        <XAxis dataKey="time" tickFormatter={(value: number) => new Date(value).toLocaleTimeString()} stroke="#657479" tick={{ fill: '#8b999d', fontSize: 10 }} minTickGap={35} />
        <YAxis stroke="#657479" tick={{ fill: '#8b999d', fontSize: 10 }} width={48} />
        <Tooltip labelFormatter={(value) => new Date(Number(value)).toLocaleString()} contentStyle={{ background: '#172125', border: '1px solid #344348', borderRadius: 6, color: '#e6eeed', fontSize: 12 }} />
        <Legend wrapperStyle={{ fontSize: 11, color: '#aab7b9' }} />
        {series.map((item, index) => <Line key={item.label} type="monotone" dataKey={item.label} stroke={palette[index % palette.length]} strokeWidth={2} dot={false} activeDot={{ r: 3 }} connectNulls />)}
      </LineChart>
    </ResponsiveContainer>
  </div>
}

function LogViewer({ lines }: { lines: LogLine[] }) {
  const [filter, setFilter] = useState('')
  const visible = lines.filter((line) => `${line.level} ${line.text}`.toLowerCase().includes(filter.toLowerCase()))
  return <div className="logs-viewer">
    <input aria-label="Filtrer les logs" placeholder="Filtrer les logs..." value={filter} onChange={(event) => setFilter(event.target.value)} />
    <div className="log-lines">{visible.map((line, index) => <div className="log-line" key={`${line.time}-${index}`}><time>{line.time}</time><b className={`log-level ${line.level.toLowerCase()}`}>{line.level}</b><span>{line.text}</span></div>)}</div>
    {!visible.length && <div className="empty-inline">Aucune ligne correspondante</div>}
  </div>
}

export default function GrafanaResult({ toolName, result }: Props) {
  const [showJson, setShowJson] = useState(false)
  const parsed = parseResult(result)
  const lowered = toolName.toLowerCase()
  const alerts = extractAlerts(parsed)
  const series = extractSeries(parsed)
  const logs = extractLogs(parsed)
  const dashboardUid = findString(parsed, ['dashboardUid', 'dashboard_uid', 'uid'])
  const panelId = findString(parsed, ['panelId', 'panel_id'])
  const sourceUrl = findString(parsed, ['frameUrl', 'frame_url', 'iframeUrl', 'iframe_url', 'panelUrl', 'panel_url', 'url', 'dashboardUrl', 'dashboard_url'])
  const imageSource = extractImage(parsed)
  const panelUrl = sourceUrl && /^https?:\/\//i.test(sourceUrl) ? sourceUrl : undefined
  const hasAlertShape = alerts.length > 0 && (lowered.includes('alert') || records(parsed).some((item) => 'annotations' in item && 'labels' in item))
  const isLogs = logs.length > 0 && (lowered.includes('loki') || lowered.includes('log'))
  const isPanel = Boolean(panelUrl || imageSource || dashboardUid || panelId || lowered.includes('dashboard') || lowered.includes('panel'))
  const isMetric = series.length > 0
  const specialized = hasAlertShape || isLogs || isMetric || isPanel

  return <div className="grafana-result">
    {specialized && <div className="result-tabs">
      <button className={!showJson ? 'active' : ''} onClick={() => setShowJson(false)}><ChartNoAxesCombined size={13} />Visualisation</button>
      <button className={showJson ? 'active' : ''} onClick={() => setShowJson(true)}><FileJson2 size={13} />JSON</button>
    </div>}
    {showJson || !specialized ? <pre className="json-result">{JSON.stringify(parsed, null, 2)}</pre> : <div className="visual-result">
      {hasAlertShape && <AlertCards alerts={alerts} />}
      {isMetric && <MetricChart series={series} />}
      {isLogs && <LogViewer lines={logs} />}
      {isPanel && <div className="panel-link-card">
        <div className="panel-icon"><ChartNoAxesCombined size={17} /></div>
        <div className="panel-copy"><b>Panel Grafana</b><span>{dashboardUid ? `Dashboard ${dashboardUid}` : 'Ouvrir le résultat dans Grafana'}{panelId ? ` · Panel ${panelId}` : ''}</span></div>
        {panelUrl && <a className="icon-button panel-open" href={panelUrl} target="_blank" rel="noreferrer" aria-label="Ouvrir dans Grafana"><ExternalLink size={16} /><span>Ouvrir dans Grafana</span></a>}
        {!panelUrl && <ArrowUpRight className="panel-arrow" size={17} />}
      </div>}
      {imageSource && <div className="panel-image"><img src={imageSource} alt="Rendu du panel Grafana" /></div>}
      {panelUrl && <div className="panel-embed"><iframe src={panelUrl} title="Aperçu du panel Grafana" loading="lazy" allowFullScreen /></div>}
    </div>}
  </div>
}
