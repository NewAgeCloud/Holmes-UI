import { lazy, Suspense, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Activity, AlertTriangle, Check, ChevronDown, Clock3, ExternalLink, LoaderCircle, Send, Square, Wrench, X } from 'lucide-react'
import type { ConversationContext, Message, PendingApproval, ToolStep } from '../types'

const GrafanaResult = lazy(() => import('../GrafanaResult'))
export type ToolDecision = { tool_call_id: string; approved: boolean; feedback?: string }

export function ToolCall({ tool }: { tool: ToolStep }) {
  const duration = tool.startedAt && tool.endedAt ? `${((tool.endedAt - tool.startedAt) / 1000).toFixed(1)} s` : ''
  const toolResult = tool.result && typeof tool.result === 'object' ? tool.result as Record<string, unknown> : null
  const resultData = toolResult?.result && typeof toolResult.result === 'object' ? toolResult.result as Record<string, unknown> : null
  const startData = tool.start && typeof tool.start === 'object' ? tool.start as Record<string, unknown> : null
  const parameters = resultData?.params ?? startData?.params ?? startData?.arguments
  const toolset = typeof toolResult?.toolset_name === 'string' ? toolResult.toolset_name : ''
  const description = typeof toolResult?.description === 'string' ? toolResult.description : ''
  const output = (tool.status === 'error' ? resultData?.error : resultData?.data) ?? resultData?.data ?? tool.result
  const isGrafana = /grafana|prometheus|loki|alert|dashboard|panel/i.test(`${tool.name} ${toolset}`)
  const statusLabel = tool.status === 'running' ? 'EN COURS' : tool.status === 'error' ? 'ÉCHEC' : tool.status === 'approval_required' ? 'VALIDATION' : tool.status === 'approved' ? 'AUTORISÉ' : tool.status === 'denied' ? 'REFUSÉ' : 'TERMINÉ'
  return <details className={`tool-call ${tool.status}`} open={tool.status === 'running' || tool.status === 'approval_required'}>
    <summary><span className="tool-icon">{tool.status === 'running' ? <LoaderCircle size={14} className="spin" /> : tool.status === 'error' || tool.status === 'approval_required' ? <AlertTriangle size={14} /> : tool.status === 'approved' ? <Check size={14} /> : tool.status === 'denied' ? <X size={14} /> : <Wrench size={14} />}</span><span className="tool-name">{toolset ? `${toolset} / ${tool.name}` : tool.name}</span><span className="tool-status">{statusLabel}</span>{duration && <span className="tool-duration"><Clock3 size={12} />{duration}</span>}<ChevronDown className="tool-chevron" size={14} /></summary>
    <div className="tool-detail">
      {description && <p>{description}</p>}
      {parameters !== undefined && parameters !== null && <details className="tool-args" open><summary>Paramètres envoyés</summary><pre>{typeof parameters === 'string' ? parameters : JSON.stringify(parameters, null, 2)}</pre></details>}
      {tool.result !== undefined && (isGrafana ? <Suspense fallback={<div className="thinking"><LoaderCircle size={13} className="spin" />Chargement de la visualisation</div>}><GrafanaResult toolName={tool.name} result={tool.result} /></Suspense> : <><b>Résultat</b><pre className="json-result">{typeof output === 'string' ? output : JSON.stringify(output, null, 2)}</pre></>)}
      {tool.result !== undefined && <details className="tool-args"><summary>Données complètes</summary><pre>{JSON.stringify(tool.result, null, 2)}</pre></details>}
    </div>
  </details>
}

function ApprovalPrompt({ approval, disabled, onDecision }: { approval: PendingApproval; disabled: boolean; onDecision: (approved: boolean) => void }) {
  return <section className="approval-prompt" aria-live="polite">
    <div className="approval-heading"><AlertTriangle size={16} /><div><strong>Validation requise</strong><span>{approval.tool_name}</span></div></div>
    {approval.description && <p>{approval.description}</p>}
    <details className="tool-args" open><summary>Action et paramètres</summary><pre>{JSON.stringify(approval.params, null, 2)}</pre></details>
    <div className="approval-actions"><button type="button" className="approval-deny" disabled={disabled} onClick={() => onDecision(false)}><X size={14} />Refuser</button><button type="button" className="approval-allow" disabled={disabled} onClick={() => onDecision(true)}><Check size={14} />Autoriser</button></div>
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
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const suggestions = ['Pourquoi les pods redémarrent-ils ?', 'Résume les alertes Grafana actives', 'Montre la latence p95 des 30 dernières minutes']
  const contextPercent = context?.estimated_tokens != null && context.limit ? context.estimated_tokens / context.limit * 100 : null
  return <section className="chat-workspace">
    <div className="chat-heading"><div><div className="eyebrow"><span className="eyebrow-line" />INVESTIGATION ACTIVE</div><h1>{messages.find((message) => message.role === 'user')?.content.slice(0, 68) || 'Nouvelle investigation'}</h1></div><div className="model-chip"><span className="model-dot" />{canChooseModel && models.length ? <select aria-label="Modèle pour cette investigation" value={model} onChange={(event) => onModelChange(event.target.value)}>{models.map((availableModel) => <option key={availableModel} value={availableModel}>{availableModel}</option>)}</select> : <span>{model || 'HolmesGPT'}</span>}{canChooseModel && <ChevronDown size={13} />}</div></div>
    <div className="conversation-scroll">
      {!messages.length && <div className="empty-state"><div className="empty-orbit"><div className="orbit-ring" /><div className="empty-core"><Activity size={28} /></div><span className="orbit-node node-a" /><span className="orbit-node node-b" /><span className="orbit-node node-c" /></div><div className="eyebrow">PRÊT POUR L’INVESTIGATION</div><h2>Qu’est-ce qui se passe<br />dans votre système ?</h2><p>Posez une question à HolmesGPT. Les panels et résultats renvoyés par ses outils seront affichés ici.</p><div className="suggestion-list">{suggestions.map((suggestion) => <button key={suggestion} onClick={() => sendMessage(suggestion)}><span>{suggestion}</span><ExternalLink size={13} /></button>)}</div></div>}
      {messages.map((message) => <article key={message.id} className={`message ${message.role}`}><div className={`message-avatar ${message.role}`}>{message.role === 'user' ? 'Y' : <Activity size={15} />}</div><div className="message-body"><div className="message-meta"><b>{message.role === 'user' ? 'Vous' : 'HolmesGPT'}</b><span>{message.role === 'assistant' ? 'ANALYSE' : 'REQUÊTE'}</span></div>{message.content && <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown></div>}{message.role === 'assistant' && message.tool_calls?.map((tool, index) => <ToolCall key={`${tool.name}-${index}`} tool={tool} />)}{message.role === 'assistant' && message.tool_calls?.filter((tool) => tool.approval).map((tool) => <ApprovalPrompt key={tool.id} approval={tool.approval!} disabled={streaming} onDecision={(approved) => sendMessage('', [{ tool_call_id: tool.approval!.tool_call_id, approved, feedback: approved ? undefined : 'Refusé par l’utilisateur.' }], message.id)} />)}{message.role === 'assistant' && streaming && message.id === messages[messages.length - 1]?.id && <div className="thinking" role="status"><span /><span /><span />{message.tool_calls?.some((tool) => tool.status === 'running') ? 'HolmesGPT exécute une commande...' : 'HolmesGPT réfléchit...'}</div>}</div></article>)}
      {error && <div className="connection-banner"><AlertTriangle size={15} /><span>{error}</span><button onClick={() => inputRef.current?.focus()}><X size={14} /></button></div>}<div ref={bottomRef} />
    </div>
    <div className="composer-wrap"><div className="usage-row" aria-live="polite">
      <div className={`usage-item ${contextPercent !== null && contextPercent > 80 ? 'usage-warning' : ''}`} title="Estimation à partir des données enregistrées : 1 token pour 4 octets. Les instructions internes de HolmesGPT ne sont pas incluses."><span>CONTEXTE ESTIMÉ (PARTIEL)</span><strong>{context?.estimated_tokens != null ? `≈ ${context.estimated_tokens.toLocaleString('fr-FR')} tokens${context.limit ? ` / ${context.limit.toLocaleString('fr-FR')}` : ' · limite indisponible'}` : context?.limit ? `Estimation indisponible / ${context.limit.toLocaleString('fr-FR')} tokens` : 'Indisponible'}</strong>{contextPercent != null && <small>≈ {contextPercent.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % consommé</small>}</div>
    </div><form className="composer" onSubmit={(event) => { event.preventDefault(); sendMessage() }}><textarea ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage() } }} placeholder="Décrivez le symptôme ou posez une question..." rows={1} aria-label="Message pour HolmesGPT" /><div className="composer-footer"><span><kbd>↵</kbd> envoyer <span className="shortcut-sep">·</span> <kbd>⇧ ↵</kbd> nouvelle ligne</span>{streaming ? <button className="stop-button" type="button" onClick={stopStream}><Square size={13} fill="currentColor" />Arrêter</button> : <button className="send-button" type="submit" disabled={!draft.trim()} aria-label="Envoyer le message"><Send size={16} /></button>}</div></form><div className="composer-disclaimer">HolmesGPT peut produire des réponses incorrectes. Vérifiez les actions suggérées avant exécution.</div></div>
  </section>
}
