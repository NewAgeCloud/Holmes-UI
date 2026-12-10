import { useEffect, useState } from 'react'
import { FileText, RefreshCw } from 'lucide-react'
import { apiFetch } from '../api'

type PromptFile = { name: string; content: string }
type PromptFiles = { system: PromptFile[]; contexts: PromptFile[] }
type PromptKind = keyof PromptFiles

export function PromptsPage({ enabled }: { enabled: boolean }) {
  const [files, setFiles] = useState<PromptFiles | null>(null)
  const [kind, setKind] = useState<PromptKind>('system')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setLoading(true)
    setError('')
    void apiFetch<PromptFiles>('prompts')
      .then((result) => { if (!cancelled) setFiles(result) })
      .catch((reason: unknown) => { if (!cancelled) { setFiles(null); setError(reason instanceof Error ? reason.message : 'Impossible de charger les fichiers.') } })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [enabled, revision])

  const entries = files?.[kind] ?? []
  return <section className="settings-scroll prompts-page">
    <div className="settings-heading"><div><div className="eyebrow"><span className="eyebrow-line" />WORKSPACE</div><h1>Prompts et contextes</h1></div><button className="secondary-button prompts-refresh" onClick={() => setRevision((value) => value + 1)} disabled={!enabled || loading} title="Actualiser"><RefreshCw size={14} />Actualiser</button></div>
    {!enabled ? <div className="mcp-empty">Consultation des prompts indisponible.</div> : <>
      <div className="prompts-tabs" role="tablist" aria-label="Type de prompt">
        <button role="tab" aria-selected={kind === 'system'} className={kind === 'system' ? 'active' : ''} onClick={() => setKind('system')}>Prompts système <span>{files?.system.length ?? 0}</span></button>
        <button role="tab" aria-selected={kind === 'contexts'} className={kind === 'contexts' ? 'active' : ''} onClick={() => setKind('contexts')}>Contextes <span>{files?.contexts.length ?? 0}</span></button>
      </div>
      {error ? <div className="settings-notice failed" role="alert">{error}</div> : loading && !files ? <div className="mcp-empty">Chargement...</div> : entries.length ? <div className="prompt-files">{entries.map((file) => <article className="prompt-file" key={file.name}><h2><FileText size={15} /><span>{file.name}</span></h2><pre>{file.content}</pre></article>)}</div> : <div className="mcp-empty">Aucun fichier {kind === 'system' ? 'de prompt système' : 'de contexte'}.</div>}
    </>}
  </section>
}