import { useEffect, useState } from 'react'
import { Activity, Bot, Check, Copy, ExternalLink, Github, LoaderCircle, LogOut, Settings2, X } from 'lucide-react'
import { apiFetch } from '../api'
import { useTranslation } from '../i18n'
import type { AppSettings } from '../types'

type DeviceFlow = { device_code: string; user_code: string; verification_uri: string; interval: number; expires_in: number }
type CopilotStatus = { connected: boolean; expired?: boolean }

export function SettingsPage({ settings, updateSettings, copilotConnected, refreshHealth, onCopilotDisconnect }: { settings: AppSettings | null; updateSettings: (value: AppSettings) => void; copilotConnected: boolean; refreshHealth: () => Promise<void>; onCopilotDisconnect: () => void }) {
  const { t } = useTranslation()
  const [model, setModel] = useState('github_copilot/claude-sonnet-4.5')
  const [holmesUrl, setHolmesUrl] = useState('http://127.0.0.1:5050')
  const [device, setDevice] = useState<DeviceFlow | null>(null)
  const [copilot, setCopilot] = useState<CopilotStatus>({ connected: copilotConnected })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => { if (settings) { setModel(settings.model); setHolmesUrl(settings.holmes_url) } }, [settings])
  useEffect(() => { void apiFetch<CopilotStatus>('auth/copilot/status').then(setCopilot).catch(() => setCopilot({ connected: false })) }, [copilotConnected])
  useEffect(() => {
    if (!device) return
    let cancelled = false
    let timer = 0
    const poll = async () => {
      try {
        const result = await apiFetch<{ status: string; interval?: number }>('auth/copilot/poll', { method: 'POST', body: JSON.stringify({ device_code: device.device_code }) })
        if (cancelled) return
        if (result.status === 'connected') { setCopilot({ connected: true }); setDevice(null); setNotice(t('connectedGitHub')); await refreshHealth(); return }
        if (result.status !== 'pending') { setDevice(null); setFailure(result.status === 'denied' ? t('githubDenied') : t('codeExpired')) ; return }
        timer = window.setTimeout(poll, (result.interval ?? device.interval) * 1000)
      } catch (reason) { if (!cancelled) setFailure(reason instanceof Error ? reason.message : t('githubFailure')) }
    }
    timer = window.setTimeout(poll, device.interval * 1000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [device, refreshHealth])

  async function connectCopilot() { setFailure(''); setNotice(''); setBusy(true); try { setDevice(await apiFetch<DeviceFlow>('auth/copilot/device-code', { method: 'POST' })) } catch (reason) { setFailure(reason instanceof Error ? reason.message : t('startConnectionFailure')) } finally { setBusy(false) } }
  async function disconnectCopilot() {
    setFailure(''); setNotice(''); setBusy(true)
    try {
      await apiFetch('auth/copilot/session', { method: 'DELETE' })
      setDevice(null)
      setCopilot({ connected: false })
      onCopilotDisconnect()
      setNotice(t('copilotDisconnected'))
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : t('disconnectCopilotFailure'))
    } finally {
      await refreshHealth()
      setBusy(false)
    }
  }
  async function saveConfiguration() { setBusy(true); setFailure(''); setNotice(''); try { const updated = await apiFetch<AppSettings>('settings', { method: 'PUT', body: JSON.stringify({ model, holmes_url: holmesUrl }) }); updateSettings(updated); setNotice(t('configurationSaved')) } catch (reason) { setFailure(reason instanceof Error ? reason.message : t('saveFailure')) } finally { setBusy(false) } }
  async function reloadHolmes() { setFailure(''); setNotice(''); try { await apiFetch('settings/reload', { method: 'POST' }); setNotice(t('reloadRequested')) } catch (reason) { setFailure(reason instanceof Error ? reason.message : t('reloadFailure')) } }
  async function copyCode() { if (!device) return; await navigator.clipboard.writeText(device.user_code); setCopied(true); window.setTimeout(() => setCopied(false), 1800) }

  return <section className="settings-scroll">
    <div className="settings-heading"><div><div className="eyebrow"><span className="eyebrow-line" />{t('workspacePreferences')}</div><h1>{t('configuration')}</h1><p>{t('modelIntegrations')}</p></div><div className="settings-stamp"><Settings2 size={17} /><span>{t('localConfig')}</span></div></div>
    {(notice || failure) && <div className={`settings-notice ${failure ? 'failed' : ''}`}><span>{failure || notice}</span><button onClick={() => { setNotice(''); setFailure('') }} aria-label={t('close')}><X size={14} /></button></div>}
    <div className="settings-grid">
      <section className="settings-section copilot-section"><div className="section-title"><span className="section-icon github"><Github size={17} /></span><div><h2>GitHub Copilot</h2><p>{t('copilotOAuth')}</p></div><span className={`connection-badge ${copilot.connected ? 'connected' : ''}`}><i />{copilot.connected ? t('connectedStatus') : t('disconnectedStatus')}</span></div><div className="section-rule" />{copilot.connected ? <div className="connected-panel"><div className="connected-check"><Check size={18} /></div><div><b>{t('copilotReady')}</b></div></div> : <div className="oauth-panel"><p>{t('oauthDescription')}</p>{device ? <div className="device-code-panel"><span className="device-label">{t('connectCode')}</span><div className="device-code-row"><strong>{device.user_code}</strong><button className="copy-button" onClick={() => void copyCode()} title={t('copyCode')}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? t('copied') : t('copy')}</button></div><a href={device.verification_uri} target="_blank" rel="noreferrer" className="github-link">{t('openDevice')} <ExternalLink size={13} /></a><div className="polling-note"><LoaderCircle size={14} className="spin" />{t('waitingAuth')}</div></div> : <button className="primary-button" onClick={() => void connectCopilot()} disabled={busy}><Github size={16} />{busy ? t('connecting') : t('connectCopilot')}</button>}</div>}{(copilot.connected || copilotConnected) && <button className="secondary-button copilot-disconnect" onClick={() => void disconnectCopilot()} disabled={busy}><LogOut size={14} />{t('disconnectCopilot')}</button>}</section>
      <section className="settings-section model-section"><div className="section-title"><span className="section-icon model"><Bot size={17} /></span><div><h2>{t('activeModel')}</h2><p>{t('routing')}</p></div></div><div className="section-rule" /><label className="field-label" htmlFor="model-input">{t('litellmModel')}</label><div className="model-input-wrap"><Bot size={15} /><select id="model-input" value={model} onChange={(event) => setModel(event.target.value)} disabled={!settings?.models.length}>{[...new Set([...(settings?.models ?? []), model])].map((item) => <option key={item} value={item}>{item}</option>)}</select></div><div className="model-hint"><span className="hint-led" />{t('copilotHeaders')}</div></section>
      <section className="settings-section mcp-inventory-section"><div className="section-title"><span className="section-icon grafana"><Activity size={17} /></span><div><h2>{t('mcpServers')}</h2><p>{t('managedReadonly')}</p></div><span className="connection-badge">{settings?.mcp_servers.length ?? 0} {(settings?.mcp_servers.length ?? 0) === 1 ? t('server') : t('servers')}</span></div><div className="section-rule" />{settings?.mcp_servers.length ? <div className="mcp-server-list">{settings.mcp_servers.map((server) => <div className="mcp-server-row" key={server.name}><div className="mcp-server-icon"><Activity size={14} /></div><div className="mcp-server-copy"><b>{server.name}</b><span>{server.description || t('mcpServerDescription')}</span>{server.url && <code>{server.url}</code>}</div><span className="mcp-mode">{server.mode}</span></div>)}</div> : <div className="mcp-empty">{t('noMcp')}</div>}</section>
      <section className="settings-section mcp-inventory-section"><div className="section-title"><span className="section-icon grafana"><Activity size={17} /></span><div><h2>{t('toolsets')}</h2><p>{t('managedReadonly')}</p></div><span className="connection-badge">{settings?.toolsets?.length ?? 0} {(settings?.toolsets?.length ?? 0) === 1 ? t('toolset') : t('toolsetsCount')}</span></div><div className="section-rule" />{settings?.toolsets?.length ? <div className="mcp-server-list">{settings.toolsets.map((toolset) => <div className="mcp-server-row" key={toolset.name}><div className="mcp-server-icon"><Activity size={14} /></div><div className="mcp-server-copy"><b>{toolset.name}</b></div><span className="mcp-mode">{toolset.enabled === null ? t('unspecified') : toolset.enabled ? t('enabled') : t('disabled')}</span></div>)}</div> : <div className="mcp-empty">{t('noToolsets')}</div>}</section>
      <section className="settings-section runtime-section"><div className="section-title"><span className="section-icon runtime"><Activity size={17} /></span><div><h2>{t('holmesRuntime')}</h2><p>{t('reloadConfig')}</p></div></div><div className="section-rule" /><label className="field-label" htmlFor="holmes-url">{t('holmesUrl')}</label><div className="url-field"><Activity size={15} /><input id="holmes-url" value={holmesUrl} onChange={(event) => setHolmesUrl(event.target.value)} placeholder="http://127.0.0.1:5050" spellCheck={false} /></div><div className="runtime-row"><div><b>{t('restartServer')}</b><span>{t('restartDescription')}</span></div><button className="secondary-button" onClick={() => void reloadHolmes()}><Activity size={14} />{t('reload')}</button></div></section>
    </div>
    <div className="settings-actions"><span><span className="save-led" />{t('changesStored')}</span><button className="primary-button save-button" onClick={() => void saveConfiguration()} disabled={busy || !settings}><Check size={15} />{t('saveConfiguration')}</button></div>
  </section>
}
