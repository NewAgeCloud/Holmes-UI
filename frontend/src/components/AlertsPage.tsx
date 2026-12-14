import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, RefreshCw, Search } from 'lucide-react'
import { apiFetch } from '../api'
import { useTranslation } from '../i18n'

export type GrafanaAlert = {
  fingerprint: string
  labels: Record<string, string>
  annotations: Record<string, string>
  startsAt?: string
  status: { state: string }
  source?: string
}

type AlertSource = { id: string; status: 'ok' | 'error'; error?: string }
type Organization = { id: string; status: 'ok' | 'partial' | 'error'; error?: string; alerts: GrafanaAlert[]; sources?: AlertSource[] }

export function AlertsPage({ onAnalyze, streaming }: { onAnalyze: (organization: string, alert: GrafanaAlert) => void; streaming: boolean }) {
  const { t, language } = useTranslation()
  const [organizations, setOrganizations] = useState<Organization[] | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [updated, setUpdated] = useState<Date | null>(null)
  const active = useRef(false)
  const mounted = useRef(false)
  const sourceName = (source: string) => source === 'grafana' ? t('grafanaAlertmanager') : source === 'datasource-discovery' ? t('alertDatasourceDiscovery') : source.startsWith('datasource:') ? `${t('alertDatasource')} ${source.slice('datasource:'.length)}` : source

  async function refresh(force = false) {
    if (active.current) return
    active.current = true
    setLoading(true)
    try {
      const result = await apiFetch<{ organizations: Organization[] }>(force ? 'alerts?refresh=true' : 'alerts')
      if (mounted.current) {
        setOrganizations(result.organizations)
        setUpdated(new Date())
        setError('')
      }
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : t('alertsLoadError'))
    } finally {
      active.current = false
      if (mounted.current) setLoading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    void refresh()
    const timer = window.setInterval(() => void refresh(), 60_000)
    return () => { mounted.current = false; window.clearInterval(timer) }
  }, [])

  return <section className="alerts-page">
    <div className="alerts-heading">
      <div><h1>{t('alertsTitle')}</h1>{updated && <span>{t('alertsUpdated')}: {updated.toLocaleTimeString(language)}</span>}</div>
      <button className="secondary-button" onClick={() => void refresh(true)} disabled={loading} title={t('refresh')}><RefreshCw size={14} className={loading ? 'spin' : ''} />{t('refresh')}</button>
    </div>
    {error && <div className="alerts-error" role="alert">{t('alertsLoadError')}: {error}</div>}
    {!organizations && !error && <p className="alerts-empty">{t('loading')}</p>}
    {organizations?.length === 0 && <p className="alerts-empty">{t('alertsNotConfigured')}</p>}
    {organizations?.map((organization) => <section className="alerts-organization" key={organization.id}>
      <div className="alerts-organization-heading"><h2>{organization.id}</h2><span>{organization.status === 'error' ? t('failed') : organization.alerts.length}</span></div>
      {organization.sources?.filter((source) => source.status === 'error').map((source) => <p className="alerts-error" role="alert" key={source.id}>{sourceName(source.id)}: {t('alertsSourceError')} ({source.error})</p>)}
      {organization.status === 'error' && !organization.sources?.length && <p className="alerts-error" role="alert">{t('alertsOrgError')} ({organization.error})</p>}
      {organization.alerts.length === 0 ? organization.status === 'ok' && <p className="alerts-empty">{t('alertsEmpty')}</p>
          : <div className="alerts-list">{organization.alerts.map((alert, index) => <article className="alerts-row" key={`${alert.source}-${alert.fingerprint}-${index}`}>
            <AlertTriangle className="alerts-icon" size={17} />
            <div className="alerts-details">
              <div className="alerts-row-title"><strong>{alert.labels.alertname || t('alertUnnamed')}</strong><span>{alert.labels.severity || t('alertSeverityUnknown')}</span><span>{alert.status.state === 'suppressed' ? t('alertSuppressed') : alert.status.state}</span></div>
              {(alert.annotations.summary || alert.annotations.description) && <p>{alert.annotations.summary || alert.annotations.description}</p>}
              <div className="alerts-meta">{alert.source && <span>{sourceName(alert.source)}</span>}{alert.labels.namespace && <span>{alert.labels.namespace}</span>}{alert.labels.service && <span>{alert.labels.service}</span>}{alert.startsAt && <time dateTime={alert.startsAt}>{new Date(alert.startsAt).toLocaleString(language)}</time>}</div>
              <details><summary>{t('alertDetails')}</summary><pre>{JSON.stringify({ labels: alert.labels, annotations: alert.annotations }, null, 2)}</pre></details>
            </div>
            <button className="secondary-button alerts-analyze" disabled={streaming} onClick={() => onAnalyze(organization.id, alert)}><Search size={14} />{t('analyzeAlert')}</button>
          </article>)}</div>}
    </section>)}
  </section>
}