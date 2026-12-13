import { useEffect, useState } from 'react'
import { FileText, RefreshCw } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { apiFetch } from '../api'
import { useTranslation } from '../i18n'

type PromptFile = { name: string; content: string }
type PromptFiles = { system: PromptFile[]; contexts: PromptFile[] }
type PromptKind = keyof PromptFiles

export function PromptsPage({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation()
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
    <div className="settings-heading"><div><div className="eyebrow"><span className="eyebrow-line" />WORKSPACE</div><h1>{t('promptsContexts')}</h1></div><button className="secondary-button prompts-refresh" onClick={() => setRevision((value) => value + 1)} disabled={!enabled || loading} title={t('refresh')}><RefreshCw size={14} />{t('refresh')}</button></div>
    {!enabled ? <div className="mcp-empty">{t('promptsUnavailable')}</div> : <>
    <div className="prompts-tabs" role="tablist" aria-label={t('promptType')}>
      <button role="tab" aria-selected={kind === 'system'} className={kind === 'system' ? 'active' : ''} onClick={() => setKind('system')}>{t('systemPrompts')} <span>{files?.system.length ?? 0}</span></button>
      <button role="tab" aria-selected={kind === 'contexts'} className={kind === 'contexts' ? 'active' : ''} onClick={() => setKind('contexts')}>{t('contexts')} <span>{files?.contexts.length ?? 0}</span></button>
    </div>
    {error ? <div className="settings-notice failed" role="alert">{error}</div> : loading && !files ? <div className="mcp-empty">{t('loading')}</div> : entries.length ? <div className="prompt-files">{entries.map((file) => <article className="prompt-file" key={file.name}><h2><FileText size={15} /><span>{file.name}</span></h2><div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{file.content}</ReactMarkdown></div></article>)}</div> : <div className="mcp-empty">{t('noFiles', { kind: kind === 'system' ? t('systemPromptKind') : t('contextKind') })}</div>}
    </>}
  </section>
}