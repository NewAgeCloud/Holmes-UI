import { useEffect, useState } from 'react'
import { Activity, Bot, Check, Copy, ExternalLink, Github, LoaderCircle, Settings2, X } from 'lucide-react'
import { apiFetch } from '../api'
import type { AppSettings } from '../types'

type DeviceFlow = { device_code: string; user_code: string; verification_uri: string; interval: number; expires_in: number }
type CopilotStatus = { connected: boolean; expired?: boolean }

export function SettingsPage({ settings, updateSettings, copilotConnected, refreshHealth }: { settings: AppSettings | null; updateSettings: (value: AppSettings) => void; copilotConnected: boolean; refreshHealth: () => Promise<void> }) {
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
        if (result.status === 'connected') { setCopilot({ connected: true }); setDevice(null); setNotice('GitHub Copilot est connecté.'); await refreshHealth(); return }
        if (result.status !== 'pending') { setDevice(null); setFailure(result.status === 'denied' ? 'Autorisation GitHub refusée.' : 'Le code a expiré. Recommencez la connexion.') ; return }
        timer = window.setTimeout(poll, (result.interval ?? device.interval) * 1000)
      } catch (reason) { if (!cancelled) setFailure(reason instanceof Error ? reason.message : 'Échec de la vérification GitHub.') }
    }
    timer = window.setTimeout(poll, device.interval * 1000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [device, refreshHealth])

  async function connectCopilot() { setFailure(''); setNotice(''); setBusy(true); try { setDevice(await apiFetch<DeviceFlow>('auth/copilot/device-code', { method: 'POST' })) } catch (reason) { setFailure(reason instanceof Error ? reason.message : 'Impossible de démarrer la connexion GitHub.') } finally { setBusy(false) } }
  async function saveConfiguration() { setBusy(true); setFailure(''); setNotice(''); try { const updated = await apiFetch<AppSettings>('settings', { method: 'PUT', body: JSON.stringify({ model, holmes_url: holmesUrl }) }); updateSettings(updated); setNotice('Configuration enregistrée.') } catch (reason) { setFailure(reason instanceof Error ? reason.message : 'Échec de l’enregistrement.') } finally { setBusy(false) } }
  async function reloadHolmes() { setFailure(''); setNotice(''); try { await apiFetch('settings/reload', { method: 'POST' }); setNotice('Redémarrage de HolmesGPT demandé. La connexion peut prendre quelques secondes.') } catch (reason) { setFailure(reason instanceof Error ? reason.message : 'Impossible de redémarrer HolmesGPT.') } }
  async function copyCode() { if (!device) return; await navigator.clipboard.writeText(device.user_code); setCopied(true); window.setTimeout(() => setCopied(false), 1800) }

  return <section className="settings-scroll">
    <div className="settings-heading"><div><div className="eyebrow"><span className="eyebrow-line" />PRÉFÉRENCES DU WORKSPACE</div><h1>Configuration</h1><p>Modèles, intégrations et connexions de cette instance.</p></div><div className="settings-stamp"><Settings2 size={17} /><span>LOCAL<br />CONFIG</span></div></div>
    {(notice || failure) && <div className={`settings-notice ${failure ? 'failed' : ''}`}><span>{failure || notice}</span><button onClick={() => { setNotice(''); setFailure('') }} aria-label="Fermer"><X size={14} /></button></div>}
    <div className="settings-grid">
      <section className="settings-section copilot-section"><div className="section-title"><span className="section-icon github"><Github size={17} /></span><div><h2>GitHub Copilot</h2><p>Connexion OAuth via LiteLLM</p></div><span className={`connection-badge ${copilot.connected ? 'connected' : ''}`}><i />{copilot.connected ? 'CONNECTÉ' : 'DÉCONNECTÉ'}</span></div><div className="section-rule" />{copilot.connected ? <div className="connected-panel"><div className="connected-check"><Check size={18} /></div><div><b>Copilot prêt</b><span>Le jeton est conservé dans le volume persistant du workspace.</span></div></div> : <div className="oauth-panel"><p>Autorisez HolmesGPT à utiliser les modèles disponibles dans votre abonnement Copilot.</p>{device ? <div className="device-code-panel"><span className="device-label">VOTRE CODE DE CONNEXION</span><div className="device-code-row"><strong>{device.user_code}</strong><button className="copy-button" onClick={() => void copyCode()} title="Copier le code">{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copié' : 'Copier'}</button></div><a href={device.verification_uri} target="_blank" rel="noreferrer" className="github-link">Ouvrir github.com/login/device <ExternalLink size={13} /></a><div className="polling-note"><LoaderCircle size={14} className="spin" />En attente de l’autorisation GitHub...</div></div> : <button className="primary-button" onClick={() => void connectCopilot()} disabled={busy}><Github size={16} />{busy ? 'Connexion...' : 'Connecter GitHub Copilot'}</button>}</div>}</section>
      <section className="settings-section model-section"><div className="section-title"><span className="section-icon model"><Bot size={17} /></span><div><h2>Modèle actif</h2><p>Routage des requêtes HolmesGPT</p></div></div><div className="section-rule" /><label className="field-label" htmlFor="model-input">MODÈLE LITELLM</label><div className="model-input-wrap"><Bot size={15} /><select id="model-input" value={model} onChange={(event) => setModel(event.target.value)} disabled={!settings?.models.length}>{[...new Set([...(settings?.models ?? []), model])].map((item) => <option key={item} value={item}>{item}</option>)}</select></div><div className="model-hint"><span className="hint-led" />En-têtes Copilot requis injectés automatiquement</div></section>
      <section className="settings-section mcp-inventory-section"><div className="section-title"><span className="section-icon grafana"><Activity size={17} /></span><div><h2>Serveurs MCP configurés</h2><p>Configuration gérée par HolmesGPT · lecture seule</p></div><span className="connection-badge">{settings?.mcp_servers.length ?? 0} SERVEUR{settings?.mcp_servers.length === 1 ? '' : 'S'}</span></div><div className="section-rule" />{settings?.mcp_servers.length ? <div className="mcp-server-list">{settings.mcp_servers.map((server) => <div className="mcp-server-row" key={server.name}><div className="mcp-server-icon"><Activity size={14} /></div><div className="mcp-server-copy"><b>{server.name}</b><span>{server.description || 'Serveur MCP HolmesGPT'}</span>{server.url && <code>{server.url}</code>}</div><span className="mcp-mode">{server.mode}</span></div>)}</div> : <div className="mcp-empty">Aucun serveur MCP déclaré dans la configuration HolmesGPT.</div>}</section>
      <section className="settings-section mcp-inventory-section"><div className="section-title"><span className="section-icon grafana"><Activity size={17} /></span><div><h2>ToolSets configurés</h2><p>Configuration gérée par HolmesGPT · lecture seule</p></div><span className="connection-badge">{settings?.toolsets?.length ?? 0} TOOLSET{settings?.toolsets?.length === 1 ? '' : 'S'}</span></div><div className="section-rule" />{settings?.toolsets?.length ? <div className="mcp-server-list">{settings.toolsets.map((toolset) => <div className="mcp-server-row" key={toolset.name}><div className="mcp-server-icon"><Activity size={14} /></div><div className="mcp-server-copy"><b>{toolset.name}</b></div><span className="mcp-mode">{toolset.enabled === null ? 'Non précisé' : toolset.enabled ? 'Activé' : 'Désactivé'}</span></div>)}</div> : <div className="mcp-empty">Aucun ToolSet déclaré dans la configuration HolmesGPT.</div>}</section>
      <section className="settings-section runtime-section"><div className="section-title"><span className="section-icon runtime"><Activity size={17} /></span><div><h2>Runtime HolmesGPT</h2><p>Recharger la configuration active</p></div></div><div className="section-rule" /><label className="field-label" htmlFor="holmes-url">URL DU SERVEUR HOLMESGPT</label><div className="url-field"><Activity size={15} /><input id="holmes-url" value={holmesUrl} onChange={(event) => setHolmesUrl(event.target.value)} placeholder="http://127.0.0.1:5050" spellCheck={false} /></div><div className="runtime-row"><div><b>Redémarrer le serveur</b><span>Applique le modèle et les outils MCP après enregistrement.</span></div><button className="secondary-button" onClick={() => void reloadHolmes()}><Activity size={14} />Recharger</button></div></section>
    </div>
    <div className="settings-actions"><span><span className="save-led" />Les modifications sont stockées dans votre workspace</span><button className="primary-button save-button" onClick={() => void saveConfiguration()} disabled={busy || !settings}><Check size={15} />Enregistrer la configuration</button></div>
  </section>
}
