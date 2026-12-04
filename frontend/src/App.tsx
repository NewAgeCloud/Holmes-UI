import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  Copy,
  ExternalLink,
  FilePlus2,
  Github,
  LoaderCircle,
  Menu,
  MessageSquareText,
  Pencil,
  Search,
  Send,
  Settings2,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { apiFetch } from './api'
import type { AppSettings, Conversation, Health, Message, PendingApproval, ToolStep } from './types'

const GrafanaResult = lazy(() => import('./GrafanaResult'))

type DeviceFlow = { device_code: string; user_code: string; verification_uri: string; interval: number; expires_in: number }
type CopilotStatus = { connected: boolean; expired?: boolean }
type StreamFrame = { event: string; data: unknown }
type ToolDecision = { tool_call_id: string; approved: boolean; feedback?: string }

function eventText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const data = value as Record<string, unknown>
  for (const key of ['content', 'text', 'answer', 'message', 'final_answer', 'analysis', 'msg', 'description']) {
    if (typeof data[key] === 'string') return data[key] as string
  }
  if (typeof data.analysis === 'string') return data.analysis
  return data.data && typeof data.data === 'object' ? eventText(data.data) : typeof data.data === 'string' ? data.data : ''
}

function eventName(value: unknown): string {
  if (!value || typeof value !== 'object') return 'Outil'
  const data = value as Record<string, unknown>
  for (const key of ['tool_name', 'name', 'tool']) {
    if (typeof data[key] === 'string') return data[key] as string
  }
  const nested = data.tool_call ?? data.data ?? data.tool_call_data
  return nested && typeof nested === 'object' ? eventName(nested) : 'Outil'
}

function eventToolId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const data = value as Record<string, unknown>
  if (typeof data.tool_call_id === 'string') return data.tool_call_id
  if (typeof data.id === 'string') return data.id
  return eventToolId(data.tool_call ?? data.data ?? data.tool_call_data)
}

function eventApprovals(value: unknown): PendingApproval[] {
  if (!value || typeof value !== 'object' || !('pending_approvals' in value)) return []
  const approvals = (value as { pending_approvals?: unknown }).pending_approvals
  if (!Array.isArray(approvals)) return []
  return approvals.filter((item): item is PendingApproval => Boolean(item && typeof item === 'object' &&
    'tool_call_id' in item && typeof item.tool_call_id === 'string' &&
    'tool_name' in item && typeof item.tool_name === 'string')).map((item) => ({
    tool_call_id: item.tool_call_id,
    tool_name: item.tool_name,
    description: typeof item.description === 'string' ? item.description : '',
    params: item.params ?? {},
  }))
}

function parseFrame(block: string): StreamFrame | null {
  let event = 'message'
  const data: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim() || 'message'
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  if (!data.length) return null
  const text = data.join('\n')
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && 'event' in parsed && typeof parsed.event === 'string') event = parsed.event
    return { event, data: parsed }
  } catch {
    return { event, data: text }
  }
}

function timeAgo(value: string) {
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime())
  if (!Number.isFinite(elapsed)) return 'à l’instant'
  if (elapsed < 60_000) return 'à l’instant'
  if (elapsed < 3_600_000) return `il y a ${Math.floor(elapsed / 60_000)} min`
  if (elapsed < 86_400_000) return `il y a ${Math.floor(elapsed / 3_600_000)} h`
  return new Date(value).toLocaleDateString()
}

function statusClass(status?: string) {
  return status === 'up' ? 'up' : 'down'
}

function App() {
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [search, setSearch] = useState('')
  const [health, setHealth] = useState<Health | null>(null)
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [chatModel, setChatModel] = useState('')
  const [mobileMenu, setMobileMenu] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const onSettings = location.pathname === '/settings'
  const activeModel = selectedId
    ? conversations.find((conversation) => conversation.id === selectedId)?.model ?? chatModel
    : chatModel || settings?.model || ''

  async function refreshConversations(query = '') {
    try {
      const params = query ? `?q=${encodeURIComponent(query)}` : ''
      setConversations(await apiFetch<Conversation[]>(`conversations${params}`))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Impossible de charger l’historique')
    }
  }

  async function refreshHealth() {
    try {
      setHealth(await apiFetch<Health>('health'))
    } catch {
      setHealth(null)
    }
  }

  async function refreshSettings() {
    try {
      setSettings(await apiFetch<AppSettings>('settings'))
    } catch {
      setSettings(null)
    }
  }

  useEffect(() => {
    void refreshConversations()
    void refreshHealth()
    void refreshSettings()
    const healthTimer = window.setInterval(() => void refreshHealth(), 15_000)
    const historyTimer = window.setInterval(() => void refreshConversations(), 30_000)
    return () => {
      window.clearInterval(healthTimer)
      window.clearInterval(historyTimer)
      controller.current?.abort()
    }
  }, [])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' }))
    return () => window.cancelAnimationFrame(frame)
  }, [messages])

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshConversations(search), 180)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    if (!selectedId && !messages.length && settings?.model) setChatModel(settings.model)
  }, [settings?.model, selectedId, messages.length])

  async function selectConversation(id: string) {
    setError('')
    try {
      const detail = await apiFetch<Conversation & { messages: Message[] }>(`conversations/${encodeURIComponent(id)}`)
      setSelectedId(id)
      setChatModel(detail.model)
      setMessages(detail.messages.map((message) => ({
        ...message,
        tool_calls: (message.tool_calls ?? []).map((tool) => ({ ...tool, status: tool.status ?? 'complete' })),
      })))
      setMobileMenu(false)
      navigate('/')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Impossible de charger la conversation')
    }
  }

  function newInvestigation() {
    controller.current?.abort()
    setSelectedId(null)
    setChatModel(settings?.model ?? '')
    setMobileMenu(false)
    setMessages([])
    setDraft('')
    setError('')
    navigate('/')
  }

  async function removeConversation(id: string) {
    if (!window.confirm('Supprimer cette investigation et son historique ?')) return
    try {
      await apiFetch(`conversations/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (selectedId === id) newInvestigation()
      await refreshConversations(search)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'La suppression a échoué')
    }
  }

  async function renameConversation(conversation: Conversation) {
    const title = window.prompt('Nom de l’investigation', conversation.title)?.trim()
    if (!title || title === conversation.title) return
    try {
      await apiFetch(`conversations/${encodeURIComponent(conversation.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      })
      await refreshConversations(search)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Le renommage a échoué')
    }
  }

  async function sendMessage(value = draft, toolDecisions?: ToolDecision[], resumeAssistantId?: string) {
    const text = value.trim()
    if ((!text && !toolDecisions?.length) || streaming) return
    if (toolDecisions?.length && !selectedId) {
      setError('Cette approbation ne peut pas être reprise sans conversation active.')
      return
    }
    const model = activeModel
    setDraft('')
    setError('')
    const assistantId = resumeAssistantId ?? crypto.randomUUID()
    if (resumeAssistantId && toolDecisions) {
      setMessages((current) => current.map((item) => item.id === resumeAssistantId ? {
        ...item,
        tool_calls: (item.tool_calls ?? []).map((tool) => {
          const decision = toolDecisions.find((entry) => entry.tool_call_id === tool.id)
          return decision ? { ...tool, status: decision.approved ? 'approved' : 'denied', approval: undefined } : tool
        }),
      } : item))
    } else {
      const userId = crypto.randomUUID()
      setMessages((current) => [...current,
        { id: userId, role: 'user', content: text },
        { id: assistantId, role: 'assistant', content: '', tool_calls: [] },
      ])
    }
    const abortController = new AbortController()
    controller.current = abortController
    setStreaming(true)
    try {
      const response = await fetch('./api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          conversation_id: selectedId,
          message: text || undefined,
          model,
          tool_decisions: toolDecisions,
        }),
        signal: abortController.signal,
      })
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => null)
        throw new Error(body?.detail ?? `HolmesGPT a répondu ${response.status}`)
      }
      const responseConversationId = response.headers.get('X-Conversation-Id')
      if (responseConversationId) setSelectedId(responseConversationId)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let answerText = ''
      const handleEvent = async (frame: StreamFrame) => {
        const payload = frame.data
        if (frame.event === 'start_tool_calling') {
          const step: ToolStep = { id: eventToolId(payload), name: eventName(payload), status: 'running', start: payload, startedAt: Date.now() }
          setMessages((current) => current.map((item) => {
            if (item.id !== assistantId) return item
            const tools = [...(item.tool_calls ?? [])]
            const index = step.id ? tools.findIndex((tool) => tool.id === step.id && (tool.status === 'approved' || tool.status === 'denied')) : -1
            if (index < 0) tools.push(step)
            else tools[index] = { ...tools[index], ...step, approval: undefined }
            return { ...item, tool_calls: tools }
          }))
        } else if (frame.event === 'tool_calling_result') {
          const toolId = eventToolId(payload)
          const result = payload && typeof payload === 'object' && 'result' in payload ? payload.result : payload
          const failed = Boolean(result && typeof result === 'object' && (
            ('error' in result && Boolean(result.error)) || ('status' in result && (result.status === 'error' || result.status === 'approval_required')) || ('success' in result && result.success === false)
          ))
          setMessages((current) => current.map((item) => {
            if (item.id !== assistantId) return item
            const tools = [...(item.tool_calls ?? [])]
            let index = -1
            for (let cursor = tools.length - 1; cursor >= 0; cursor -= 1) {
              if (toolId
                ? tools[cursor].id === toolId && ['running', 'approved', 'denied'].includes(tools[cursor].status)
                : tools[cursor].status === 'running') {
                index = cursor
                break
              }
            }
            if (index < 0) {
              tools.push({ id: toolId, name: eventName(payload), status: failed ? 'error' : 'complete', result: payload, endedAt: Date.now() })
            } else {
              tools[index] = { ...tools[index], name: eventName(payload) === 'Outil' ? tools[index].name : eventName(payload), status: failed ? 'error' : 'complete', result: payload, endedAt: Date.now() }
            }
            return { ...item, tool_calls: tools }
          }))
        } else if (frame.event === 'ai_message') {
          const textPart = eventText(payload)
          if (textPart) {
            answerText += textPart
            const visible = answerText
            setMessages((current) => current.map((item) => item.id === assistantId ? { ...item, content: visible } : item))
          }
        } else if (frame.event === 'ai_answer_end') {
          const finalText = eventText(payload)
          if (finalText) {
            let position = finalText.startsWith(answerText) ? answerText.length : 0
            const step = Math.max(3, Math.ceil(finalText.length / 120))
            while (position < finalText.length && !abortController.signal.aborted) {
              position = Math.min(finalText.length, position + step)
              const visible = finalText.slice(0, position)
              setMessages((current) => current.map((item) => item.id === assistantId ? { ...item, content: visible } : item))
              if (position < finalText.length) await new Promise((resolve) => window.setTimeout(resolve, 25))
            }
            answerText = finalText
          }
        } else if (frame.event === 'error') {
          const message = eventText(payload) || 'Une erreur est survenue pendant le flux.'
          setMessages((current) => current.map((item) => item.id === assistantId ? { ...item, content: `**Erreur :** ${message}` } : item))
          setError(message)
        } else if (frame.event === 'approval_required') {
          const approvals = eventApprovals(payload)
          setMessages((current) => current.map((item) => {
            if (item.id !== assistantId) return item
            const tools = [...(item.tool_calls ?? [])]
            for (const approval of approvals) {
              const index = tools.findIndex((tool) => tool.id === approval.tool_call_id)
              const step: ToolStep = { id: approval.tool_call_id, name: approval.tool_name, status: 'approval_required', approval }
              if (index >= 0) tools[index] = { ...tools[index], ...step }
              else tools.push(step)
            }
            return {
              ...item,
              content: item.content || (approvals.length ? 'HolmesGPT a mis en pause l’investigation. Vérifiez l’action demandée avant de décider.' : `> Approbation requise : ${eventText(payload) || 'HolmesGPT attend une approbation pour poursuivre.'}`),
              tool_calls: tools,
            }
          }))
        }
      }
      while (true) {
        const { value: chunk, done } = await reader.read()
        buffer += decoder.decode(chunk, { stream: !done })
        let boundary = buffer.indexOf('\n\n')
        while (boundary >= 0) {
          const frame = parseFrame(buffer.slice(0, boundary))
          if (frame) await handleEvent(frame)
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf('\n\n')
        }
        if (done) break
      }
      if (buffer.trim()) {
        const frame = parseFrame(buffer)
        if (frame) await handleEvent(frame)
      }
      await refreshConversations(search)
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) {
        const message = reason instanceof Error ? reason.message : 'Connexion au serveur impossible'
        setError(message)
        setMessages((current) => current.map((item) => item.id === assistantId && !item.content ? { ...item, content: `**Connexion interrompue :** ${message}` } : item))
      }
    } finally {
      controller.current = null
      setStreaming(false)
    }
  }

  function stopStream() {
    controller.current?.abort()
    controller.current = null
    setStreaming(false)
  }

  return <div className="app-shell">
    {mobileMenu && <button className="mobile-scrim" aria-label="Fermer le menu" onClick={() => setMobileMenu(false)} />}
    <aside className={`sidebar ${mobileMenu ? 'mobile-open' : ''}`}>
      <Link to="/" className="brand" onClick={newInvestigation} aria-label="Holmes UI — nouvelle investigation">
        <img src="./brand/holmes-logo.svg" alt="Holmes UI — Observability Desk" />
      </Link>
      <button className="new-investigation" onClick={newInvestigation}><FilePlus2 size={16} /><span>Nouvelle investigation</span><kbd>⌘ K</kbd></button>
      <label className="search-box"><Search size={15} /><input placeholder="Rechercher..." value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>/</kbd></label>
      <div className="history-heading"><span>HISTORIQUE</span><span>{conversations.length.toString().padStart(2, '0')}</span></div>
      <div className="conversation-list">
        {conversations.map((conversation) => <div key={conversation.id} className={`conversation-row ${selectedId === conversation.id && !onSettings ? 'selected' : ''}`}>
          <button className="conversation-open" onClick={() => void selectConversation(conversation.id)}>
            <MessageSquareText size={15} /><span className="conversation-title">{conversation.title}</span><small>{timeAgo(conversation.updated_at)}</small>
          </button>
          <div className="conversation-actions">
            <button title="Renommer" aria-label="Renommer" onClick={() => void renameConversation(conversation)}><Pencil size={13} /></button>
            <button title="Supprimer" aria-label="Supprimer" onClick={() => void removeConversation(conversation.id)}><Trash2 size={13} /></button>
          </div>
        </div>)}
        {!conversations.length && <div className="history-empty">Vos investigations apparaîtront ici.</div>}
      </div>
      <div className="sidebar-bottom">
        <div className="connection-title"><span>CONNEXIONS</span><span className="live-dot" /></div>
        <ServiceRow name="HolmesGPT" state={health?.holmes.status} detail={health?.holmes.http_status ? `HTTP ${health.holmes.http_status}` : undefined} />
        <ServiceRow name="GitHub Copilot" state={health?.copilot ? 'up' : health ? 'down' : undefined} />
        <div className="sidebar-footer"><span>SQLite <b className={health?.sqlite === 'up' ? 'text-mint' : 'text-muted'}>{health?.sqlite ?? '...'}</b></span><Link to="/settings" onClick={() => setMobileMenu(false)} className={onSettings ? 'settings-link active' : 'settings-link'}><Settings2 size={15} />Configuration</Link></div>
      </div>
    </aside>
    <main className="main-area">
      <header className="topbar">
        <div className="crumb"><span>WORKSPACE</span><span className="crumb-slash">/</span><b>{onSettings ? 'CONFIGURATION' : 'INVESTIGATION'}</b></div>
        <div className="topbar-right"><button className="mobile-menu" onClick={() => setMobileMenu(true)} aria-label="Ouvrir le menu"><Menu size={17} /></button><span className={`system-pill ${health?.holmes.status === 'up' ? 'ready' : 'waiting'}`}><i />{health?.holmes.status === 'up' ? 'SYSTÈME OPÉRATIONNEL' : 'RECONNEXION EN COURS'}</span><button className="help-button" title="État du système actualisé automatiquement"><CircleHelp size={17} /></button></div>
      </header>
      {onSettings
        ? <SettingsPage settings={settings} updateSettings={setSettings} copilotConnected={health?.copilot ?? false} refreshHealth={refreshHealth} />
        : <ChatView messages={messages} draft={draft} setDraft={setDraft} sendMessage={sendMessage} streaming={streaming} stopStream={stopStream} error={error} bottomRef={bottomRef} model={activeModel} models={settings?.models ?? []} canChooseModel={!selectedId && messages.length === 0} onModelChange={setChatModel} />}
    </main>
  </div>
}

function ServiceRow({ name, state, detail }: { name: string; state?: string; detail?: string }) {
  return <div className="service-row"><span className={`service-indicator ${statusClass(state)}`} /><span>{name}</span><small>{detail ?? (state === 'up' ? 'connecté' : state === 'down' ? 'hors ligne' : '...')}</small></div>
}

function ChatView({ messages, draft, setDraft, sendMessage, streaming, stopStream, error, bottomRef, model, models, canChooseModel, onModelChange }: {
  messages: Message[]
  draft: string
  setDraft: (value: string) => void
  sendMessage: (value?: string, toolDecisions?: ToolDecision[], resumeAssistantId?: string) => void
  streaming: boolean
  stopStream: () => void
  error: string
  bottomRef: React.RefObject<HTMLDivElement>
  model: string
  models: string[]
  canChooseModel: boolean
  onModelChange: (value: string) => void
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const suggestions = ['Pourquoi les pods redémarrent-ils ?', 'Résume les alertes Grafana actives', 'Montre la latence p95 des 30 dernières minutes']
  return <section className="chat-workspace">
    <div className="chat-heading"><div><div className="eyebrow"><span className="eyebrow-line" />INVESTIGATION ACTIVE</div><h1>{messages.find((message) => message.role === 'user')?.content.slice(0, 68) || 'Nouvelle investigation'}</h1></div><div className="model-chip"><span className="model-dot" />{canChooseModel && models.length ? <select aria-label="Modèle pour cette investigation" value={model} onChange={(event) => onModelChange(event.target.value)}>{models.map((availableModel) => <option key={availableModel} value={availableModel}>{availableModel}</option>)}</select> : <span>{model || 'HolmesGPT'}</span>}{canChooseModel && <ChevronDown size={13} />}</div></div>
    <div className="conversation-scroll">
      {!messages.length && <div className="empty-state">
        <div className="empty-orbit"><div className="orbit-ring" /><div className="empty-core"><Activity size={28} /></div><span className="orbit-node node-a" /><span className="orbit-node node-b" /><span className="orbit-node node-c" /></div>
        <div className="eyebrow">PRÊT POUR L’INVESTIGATION</div><h2>Qu’est-ce qui se passe<br />dans votre système ?</h2><p>Posez une question à HolmesGPT. Les panels et résultats renvoyés par ses outils seront affichés ici.</p>
        <div className="suggestion-list">{suggestions.map((suggestion) => <button key={suggestion} onClick={() => sendMessage(suggestion)}><span>{suggestion}</span><ExternalLink size={13} /></button>)}</div>
      </div>}
      {messages.map((message) => <article key={message.id} className={`message ${message.role}`}>
        <div className={`message-avatar ${message.role}`}>{message.role === 'user' ? 'Y' : <Activity size={15} />}</div>
        <div className="message-body">
          <div className="message-meta"><b>{message.role === 'user' ? 'Vous' : 'HolmesGPT'}</b><span>{message.role === 'assistant' ? 'ANALYSE' : 'REQUÊTE'}</span></div>
          {message.content && <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown></div>}
          {message.role === 'assistant' && message.tool_calls?.map((tool, index) => <ToolCall key={`${tool.name}-${index}`} tool={tool} />)}
          {message.role === 'assistant' && message.tool_calls?.filter((tool) => tool.approval).map((tool) => <ApprovalPrompt key={tool.id} approval={tool.approval!} disabled={streaming} onDecision={(approved) => sendMessage('', [{ tool_call_id: tool.approval!.tool_call_id, approved, feedback: approved ? undefined : 'Refusé par l’utilisateur.' }], message.id)} />)}
          {message.role === 'assistant' && !message.content && streaming && message.id === messages[messages.length - 1]?.id && <div className="thinking" role="status"><span /><span /><span /> Holmes analyse votre demande...</div>}
        </div>
      </article>)}
      {error && <div className="connection-banner"><AlertTriangle size={15} /><span>{error}</span><button onClick={() => inputRef.current?.focus()}><X size={14} /></button></div>}
      <div ref={bottomRef} />
    </div>
    <div className="composer-wrap">
      {!messages.length && <div className="composer-context"><span className="context-led" />Les outils d’observabilité sont prêts</div>}
      <form className="composer" onSubmit={(event) => { event.preventDefault(); sendMessage() }}>
        <textarea ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage() } }} placeholder="Décrivez le symptôme ou posez une question..." rows={1} aria-label="Message pour HolmesGPT" />
        <div className="composer-footer"><span><kbd>↵</kbd> envoyer <span className="shortcut-sep">·</span> <kbd>⇧ ↵</kbd> nouvelle ligne</span>{streaming ? <button className="stop-button" type="button" onClick={stopStream}><Square size={13} fill="currentColor" />Arrêter</button> : <button className="send-button" type="submit" disabled={!draft.trim()} aria-label="Envoyer le message"><Send size={16} /></button>}</div>
      </form>
      <div className="composer-disclaimer">HolmesGPT peut produire des réponses incorrectes. Vérifiez les actions suggérées avant exécution.</div>
    </div>
  </section>
}

function ToolCall({ tool }: { tool: ToolStep }) {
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

function SettingsPage({ settings, updateSettings, copilotConnected, refreshHealth }: {
  settings: AppSettings | null
  updateSettings: (value: AppSettings) => void
  copilotConnected: boolean
  refreshHealth: () => Promise<void>
}) {
  const [model, setModel] = useState('github_copilot/claude-sonnet-4.5')
  const [holmesUrl, setHolmesUrl] = useState('http://127.0.0.1:5050')
  const [device, setDevice] = useState<DeviceFlow | null>(null)
  const [copilot, setCopilot] = useState<CopilotStatus>({ connected: copilotConnected })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!settings) return
    setModel(settings.model)
    setHolmesUrl(settings.holmes_url)
  }, [settings])

  useEffect(() => {
    void apiFetch<CopilotStatus>('auth/copilot/status').then(setCopilot).catch(() => setCopilot({ connected: false }))
  }, [copilotConnected])

  useEffect(() => {
    if (!device) return
    let cancelled = false
    let timer = 0
    const poll = async () => {
      try {
        const result = await apiFetch<{ status: string; interval?: number }>('auth/copilot/poll', {
          method: 'POST', body: JSON.stringify({ device_code: device.device_code }),
        })
        if (cancelled) return
        if (result.status === 'connected') {
          setCopilot({ connected: true })
          setDevice(null)
          setNotice('GitHub Copilot est connecté.')
          await refreshHealth()
          return
        }
        if (result.status !== 'pending') {
          setDevice(null)
          setFailure(result.status === 'denied' ? 'Autorisation GitHub refusée.' : 'Le code a expiré. Recommencez la connexion.')
          return
        }
        timer = window.setTimeout(poll, (result.interval ?? device.interval) * 1000)
      } catch (reason) {
        if (!cancelled) setFailure(reason instanceof Error ? reason.message : 'Échec de la vérification GitHub.')
      }
    }
    timer = window.setTimeout(poll, device.interval * 1000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [device, refreshHealth])

  async function connectCopilot() {
    setFailure('')
    setNotice('')
    setBusy(true)
    try {
      setDevice(await apiFetch<DeviceFlow>('auth/copilot/device-code', { method: 'POST' }))
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : 'Impossible de démarrer la connexion GitHub.')
    } finally {
      setBusy(false)
    }
  }

  async function saveConfiguration() {
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      const updated = await apiFetch<AppSettings>('settings', {
        method: 'PUT', body: JSON.stringify({ model, holmes_url: holmesUrl }),
      })
      updateSettings(updated)
      setNotice('Configuration enregistrée.')
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : 'Échec de l’enregistrement.')
    } finally {
      setBusy(false)
    }
  }

  async function reloadHolmes() {
    setFailure('')
    setNotice('')
    try {
      await apiFetch('settings/reload', { method: 'POST' })
      setNotice('Redémarrage de HolmesGPT demandé. La connexion peut prendre quelques secondes.')
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : 'Impossible de redémarrer HolmesGPT.')
    }
  }

  async function copyCode() {
    if (!device) return
    await navigator.clipboard.writeText(device.user_code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  return <section className="settings-scroll">
    <div className="settings-heading"><div><div className="eyebrow"><span className="eyebrow-line" />PRÉFÉRENCES DU WORKSPACE</div><h1>Configuration</h1><p>Modèles, intégrations et connexions de cette instance.</p></div><div className="settings-stamp"><Settings2 size={17} /><span>LOCAL<br />CONFIG</span></div></div>
    {(notice || failure) && <div className={`settings-notice ${failure ? 'failed' : ''}`}><span>{failure || notice}</span><button onClick={() => { setNotice(''); setFailure('') }} aria-label="Fermer"><X size={14} /></button></div>}
    <div className="settings-grid">
      <section className="settings-section copilot-section">
        <div className="section-title"><span className="section-icon github"><Github size={17} /></span><div><h2>GitHub Copilot</h2><p>Connexion OAuth via LiteLLM</p></div><span className={`connection-badge ${copilot.connected ? 'connected' : ''}`}><i />{copilot.connected ? 'CONNECTÉ' : 'DÉCONNECTÉ'}</span></div>
        <div className="section-rule" />
        {copilot.connected ? <div className="connected-panel"><div className="connected-check"><Check size={18} /></div><div><b>Copilot prêt</b><span>Le jeton est conservé dans le volume persistant du workspace.</span></div></div> : <div className="oauth-panel"><p>Autorisez HolmesGPT à utiliser les modèles disponibles dans votre abonnement Copilot.</p>
          {device ? <div className="device-code-panel"><span className="device-label">VOTRE CODE DE CONNEXION</span><div className="device-code-row"><strong>{device.user_code}</strong><button className="copy-button" onClick={() => void copyCode()} title="Copier le code">{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copié' : 'Copier'}</button></div><a href={device.verification_uri} target="_blank" rel="noreferrer" className="github-link">Ouvrir github.com/login/device <ExternalLink size={13} /></a><div className="polling-note"><LoaderCircle size={14} className="spin" />En attente de l’autorisation GitHub...</div></div> : <button className="primary-button" onClick={() => void connectCopilot()} disabled={busy}><Github size={16} />{busy ? 'Connexion...' : 'Connecter GitHub Copilot'}</button>}
        </div>}
      </section>
      <section className="settings-section model-section">
        <div className="section-title"><span className="section-icon model"><Bot size={17} /></span><div><h2>Modèle actif</h2><p>Routage des requêtes HolmesGPT</p></div></div><div className="section-rule" />
        <label className="field-label" htmlFor="model-input">MODÈLE LITELLM</label><div className="model-input-wrap"><Bot size={15} /><select id="model-input" value={model} onChange={(event) => setModel(event.target.value)} disabled={!settings?.models.length}>{[...new Set([...(settings?.models ?? []), model])].map((item) => <option key={item} value={item}>{item}</option>)}</select></div>
        <div className="model-hint"><span className="hint-led" />En-têtes Copilot requis injectés automatiquement</div>
      </section>
      <section className="settings-section mcp-inventory-section">
        <div className="section-title"><span className="section-icon grafana"><Activity size={17} /></span><div><h2>Serveurs MCP configurés</h2><p>Configuration gérée par HolmesGPT · lecture seule</p></div><span className="connection-badge">{settings?.mcp_servers.length ?? 0} SERVEUR{settings?.mcp_servers.length === 1 ? '' : 'S'}</span></div><div className="section-rule" />
        {settings?.mcp_servers.length ? <div className="mcp-server-list">{settings.mcp_servers.map((server) => <div className="mcp-server-row" key={server.name}>
          <div className="mcp-server-icon"><Activity size={14} /></div>
          <div className="mcp-server-copy"><b>{server.name}</b><span>{server.description || 'Serveur MCP HolmesGPT'}</span>{server.url && <code>{server.url}</code>}</div>
          <span className="mcp-mode">{server.mode}</span>
        </div>)}</div> : <div className="mcp-empty">Aucun serveur MCP déclaré dans la configuration HolmesGPT.</div>}
      </section>
      <section className="settings-section runtime-section">
        <div className="section-title"><span className="section-icon runtime"><Activity size={17} /></span><div><h2>Runtime HolmesGPT</h2><p>Recharger la configuration active</p></div></div><div className="section-rule" />
        <label className="field-label" htmlFor="holmes-url">URL DU SERVEUR HOLMESGPT</label><div className="url-field"><Activity size={15} /><input id="holmes-url" value={holmesUrl} onChange={(event) => setHolmesUrl(event.target.value)} placeholder="http://127.0.0.1:5050" spellCheck={false} /></div>
        <div className="runtime-row"><div><b>Redémarrer le serveur</b><span>Applique le modèle et les outils MCP après enregistrement.</span></div><button className="secondary-button" onClick={() => void reloadHolmes()}><Activity size={14} />Recharger</button></div>
      </section>
    </div>
    <div className="settings-actions"><span><span className="save-led" />Les modifications sont stockées dans votre workspace</span><button className="primary-button save-button" onClick={() => void saveConfiguration()} disabled={busy || !settings}><Check size={15} />Enregistrer la configuration</button></div>
  </section>
}

export default App
