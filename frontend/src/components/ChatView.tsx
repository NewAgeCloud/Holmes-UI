import { lazy, Suspense, useRef } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Activity, AlertTriangle, Check, ChevronDown, Clock3, ExternalLink, LoaderCircle, Send, Square, Wrench, X } from 'lucide-react'
import { useTranslation } from '../i18n'
import type { ConversationContext, Message, PendingApproval, ToolStep } from '../types'

const GrafanaResult = lazy(() => import('../GrafanaResult'))
export type ToolDecision = { tool_call_id: string; approved: boolean; feedback?: string }

function toolImageSource(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const source = toolImageSource(item)
      if (source) return source
    }
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const mime = record.mimeType ?? record.mime_type
    if (typeof record.data === 'string' && typeof mime === 'string' && /^image\/[a-z0-9.+-]+$/i.test(mime)) {
      return record.data.startsWith('data:') ? record.data : `data:${mime};base64,${record.data}`
    }
    for (const item of Object.values(record)) {
      const source = toolImageSource(item)
      if (source) return source
    }
  }
  return undefined
}

export function ToolCall({ tool }: { tool: ToolStep }) {
  const { t } = useTranslation()
  const duration = tool.startedAt && tool.endedAt ? `${((tool.endedAt - tool.startedAt) / 1000).toFixed(1)} s` : ''
  const toolResult = tool.result && typeof tool.result === 'object' ? tool.result as Record<string, unknown> : null
  const resultData = toolResult?.result && typeof toolResult.result === 'object' ? toolResult.result as Record<string, unknown> : null
  const startData = tool.start && typeof tool.start === 'object' ? tool.start as Record<string, unknown> : null
  const parameters = resultData?.params ?? startData?.params ?? startData?.arguments
  const toolset = typeof toolResult?.toolset_name === 'string' ? toolResult.toolset_name : ''
  const description = typeof toolResult?.description === 'string' ? toolResult.description : ''
  const output = (tool.status === 'error' ? resultData?.error : resultData?.data) ?? resultData?.data ?? tool.result
  const isGrafana = /grafana|prometheus|loki|alert|dashboard|panel/i.test(`${tool.name} ${toolset}`)
  const statusLabel = tool.status === 'running' ? t('running') : tool.status === 'error' ? t('failed') : tool.status === 'approval_required' ? t('validation') : tool.status === 'approved' ? t('approved') : tool.status === 'denied' ? t('denied') : t('complete')
  return <details className={`tool-call ${tool.status}`} open={tool.status === 'running' || tool.status === 'approval_required'}>
    <summary><span className="tool-icon">{tool.status === 'running' ? <LoaderCircle size={14} className="spin" /> : tool.status === 'error' || tool.status === 'approval_required' ? <AlertTriangle size={14} /> : tool.status === 'approved' ? <Check size={14} /> : tool.status === 'denied' ? <X size={14} /> : <Wrench size={14} />}</span><span className="tool-name">{toolset ? `${toolset} / ${tool.name}` : tool.name}</span><span className="tool-status">{statusLabel}</span>{duration && <span className="tool-duration"><Clock3 size={12} />{duration}</span>}<ChevronDown className="tool-chevron" size={14} /></summary>
    <div className="tool-detail">
      {description && <p>{description}</p>}
      {parameters !== undefined && parameters !== null && <details className="tool-args" open><summary>{t('parameters')}</summary><pre>{typeof parameters === 'string' ? parameters : JSON.stringify(parameters, null, 2)}</pre></details>}
      {tool.result !== undefined && (isGrafana ? <Suspense fallback={<div className="thinking"><LoaderCircle size={13} className="spin" />{t('loadingVisualization')}</div>}><GrafanaResult toolName={tool.name} result={tool.result} /></Suspense> : <><b>{t('result')}</b><pre className="json-result">{typeof output === 'string' ? output : JSON.stringify(output, null, 2)}</pre></>)}
      {tool.result !== undefined && <details className="tool-args"><summary>{t('fullData')}</summary><pre>{JSON.stringify(tool.result, null, 2)}</pre></details>}
    </div>
  </details>
}

function ApprovalPrompt({ approval, disabled, onDecision }: { approval: PendingApproval; disabled: boolean; onDecision: (approved: boolean) => void }) {
  const { t } = useTranslation()
  return <section className="approval-prompt" aria-live="polite">
    <div className="approval-heading"><AlertTriangle size={16} /><div><strong>{t('approvalRequired')}</strong><span>{approval.tool_name}</span></div></div>
    {approval.description && <p>{approval.description}</p>}
    <details className="tool-args" open><summary>{t('actionParameters')}</summary><pre>{JSON.stringify(approval.params, null, 2)}</pre></details>
    <div className="approval-actions"><button type="button" className="approval-deny" disabled={disabled} onClick={() => onDecision(false)}><X size={14} />{t('deny')}</button><button type="button" className="approval-allow" disabled={disabled} onClick={() => onDecision(true)}><Check size={14} />{t('allow')}</button></div>
  </section>
}

export type SendMessage = (value?: string, toolDecisions?: ToolDecision[], resumeAssistantId?: string) => void

type ChatViewProps = {
  messages: Message[]
  draft: string
  setDraft: (value: string) => void
  sendMessage: SendMessage
  streaming: boolean
  stopStream: () => void
  error: string
  bottomRef: React.RefObject<HTMLDivElement>
  model: string
  models: string[]
  canChooseModel: boolean
  onModelChange: (value: string) => void
  context: ConversationContext | null
}

export function ChatView({ messages, draft, setDraft, sendMessage, streaming, stopStream, error, bottomRef, model, models, canChooseModel, onModelChange, context }: ChatViewProps) {
  const { t, language } = useTranslation()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const suggestions = language === 'ar'
    ? ['لماذا تعاد تشغيل Pods؟', 'لخص تنبيهات Grafana النشطة', 'اعرض زمن الاستجابة p95 لآخر 30 دقيقة']
    : language === 'en'
      ? ['Why are pods restarting?', 'Summarize active Grafana alerts', 'Show p95 latency for the last 30 minutes']
      : ['Pourquoi les pods redémarrent-ils ?', 'Résume les alertes Grafana actives', 'Montre la latence p95 des 30 dernières minutes']
  const contextPercent = context?.estimated_tokens != null && context.limit ? context.estimated_tokens / context.limit * 100 : null
  return <section className="chat-workspace">
    <div className="chat-heading"><div><div className="eyebrow"><span className="eyebrow-line" />{t('activeInvestigation')}</div><h1>{messages.find((message) => message.role === 'user')?.content.slice(0, 68) || t('newInvestigationTitle')}</h1></div><div className="model-chip"><span className="model-dot" />{canChooseModel && models.length ? <select aria-label={t('modelLabel')} value={model} onChange={(event) => onModelChange(event.target.value)}>{models.map((availableModel) => <option key={availableModel} value={availableModel}>{availableModel}</option>)}</select> : <span>{model || 'HolmesGPT'}</span>}{canChooseModel && <ChevronDown size={13} />}</div></div>
    <div className="conversation-scroll">
      {!messages.length && <div className="empty-state"><div className="empty-orbit"><div className="orbit-ring" /><div className="empty-core"><Activity size={28} /></div><span className="orbit-node node-a" /><span className="orbit-node node-b" /><span className="orbit-node node-c" /></div><div className="eyebrow">{t('readyInvestigation')}</div><h2>{t('emptyTitle')}</h2><p>{t('emptyDescription')}</p><div className="suggestion-list">{suggestions.map((suggestion) => <button key={suggestion} onClick={() => sendMessage(suggestion)}><span>{suggestion}</span><ExternalLink size={13} /></button>)}</div></div>}
      {messages.map((message) => <article key={message.id} className={`message ${message.role}`}><div className={`message-avatar ${message.role}`}>{message.role === 'user' ? 'Y' : <Activity size={15} />}</div><div className="message-body"><div className="message-meta"><b>{message.role === 'user' ? t('you') : 'HolmesGPT'}</b><span>{message.role === 'assistant' ? t('analysis') : t('query')}</span></div>{message.content && <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={(url, key) => {
        if (key === 'src' && message.role === 'assistant' && url.startsWith('tool-image://')) {
          const tool = message.tool_calls?.find((item) => item.id === url.slice('tool-image://'.length))
          return toolImageSource(tool?.result) ?? ''
        }
        return defaultUrlTransform(url)
      }}>{message.content}</ReactMarkdown></div>}{message.role === 'assistant' && message.tool_calls?.map((tool, index) => <ToolCall key={`${tool.name}-${index}`} tool={tool} />)}{message.role === 'assistant' && message.tool_calls?.filter((tool) => tool.approval).map((tool) => <ApprovalPrompt key={tool.id} approval={tool.approval!} disabled={streaming} onDecision={(approved) => sendMessage('', [{ tool_call_id: tool.approval!.tool_call_id, approved, feedback: approved ? undefined : t('approvalDenied') }], message.id)} />)}{message.role === 'assistant' && streaming && message.id === messages[messages.length - 1]?.id && <div className="thinking" role="status"><span /><span /><span />{message.tool_calls?.some((tool) => tool.status === 'running') ? t('executing') : t('thinking')}</div>}</div></article>)}
      {error && <div className="connection-banner"><AlertTriangle size={15} /><span>{error}</span><button onClick={() => inputRef.current?.focus()}><X size={14} /></button></div>}<div ref={bottomRef} />
    </div>
    <div className="composer-wrap"><div className="usage-row" aria-live="polite">
      <div className={`usage-item ${contextPercent !== null && contextPercent > 80 ? 'usage-warning' : ''}`} title={language === 'ar' ? 'تقدير بناءً على البيانات المسجلة: رمز واحد لكل 4 بايتات.' : language === 'en' ? 'Estimate based on stored data: 1 token per 4 bytes. HolmesGPT internal instructions are not included.' : 'Estimation à partir des données enregistrées : 1 token pour 4 octets. Les instructions internes de HolmesGPT ne sont pas incluses.'}><span>{t('estimatedContext')}</span><strong>{context?.estimated_tokens != null ? `≈ ${context.estimated_tokens.toLocaleString(language)} tokens${context.limit ? ` / ${context.limit.toLocaleString(language)}` : ` ${t('limitUnavailable')}`}` : context?.limit ? `${t('estimatedUnavailable')} / ${context.limit.toLocaleString(language)} tokens` : t('unavailable')}</strong>{contextPercent != null && <small>{t('consumedContext', { count: contextPercent.toLocaleString(language, { maximumFractionDigits: 1 }) })}</small>}</div>
    </div><form className="composer" onSubmit={(event) => { event.preventDefault(); sendMessage() }}><textarea ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage() } }} placeholder={t('composerPlaceholder')} rows={1} aria-label={t('composerLabel')} /><div className="composer-footer"><span><kbd>↵</kbd> {t('send')} <span className="shortcut-sep">·</span> <kbd>⇧ ↵</kbd> {t('newLine')}</span>{streaming ? <button className="stop-button" type="button" onClick={stopStream}><Square size={13} fill="currentColor" />{t('stop')}</button> : <button className="send-button" type="submit" disabled={!draft.trim()} aria-label={t('sendMessage')}><Send size={16} /></button>}</div></form><div className="composer-disclaimer">{t('disclaimer')}</div></div>
  </section>
}
