import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { CircleHelp, Menu, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { apiFetch } from './api'
import { useTranslation } from './i18n'
import type { AppSettings, Conversation, ConversationContext, CopilotQuota, Health, Message, PendingApproval, ToolStep } from './types'
import { Sidebar } from './components/Sidebar'
import { ChatView } from './components/ChatView'
import type { ToolDecision } from './components/ChatView'
import { SettingsPage } from './components/SettingsPage'
import { PromptsPage } from './components/PromptsPage'
import { AlertsPage } from './components/AlertsPage'
import type { GrafanaAlert } from './components/AlertsPage'

type StreamFrame = { event: string; data: unknown }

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

function App() {
  const { t, language, setLanguage } = useTranslation()
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [search, setSearch] = useState('')
  const [health, setHealth] = useState<Health | null>(null)
  const [context, setContext] = useState<ConversationContext | null>(null)
  const [quota, setQuota] = useState<CopilotQuota | null>(null)
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [chatModel, setChatModel] = useState('')
  const [mobileMenu, setMobileMenu] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar-collapsed') === '1')
  const controller = useRef<AbortController | null>(null)
  const quotaRequest = useRef(0)
  const bottomRef = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const onPrompts = location.pathname === '/prompts' && (settings?.show_prompts ?? true)
  const onSettings = location.pathname === '/settings' || location.pathname === '/prompts'
  const onAlerts = location.pathname === '/alerts'
  const activeModel = selectedId
    ? conversations.find((conversation) => conversation.id === selectedId)?.model ?? chatModel
    : chatModel || settings?.model || ''
  const quotaUsedPercent = quota ? 100 - quota.percent_remaining : null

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

  async function refreshQuota() {
    const request = ++quotaRequest.current
    try {
      const result = await apiFetch<{ quota: CopilotQuota | null }>('auth/copilot/quota')
      if (request === quotaRequest.current) setQuota(result.quota)
    } catch {
      if (request === quotaRequest.current) setQuota(null)
    }
  }

  useEffect(() => {
    void refreshConversations()
    void refreshHealth()
    void refreshSettings()
    const healthTimer = window.setInterval(() => void refreshHealth(), 15_000)
    const historyTimer = window.setInterval(() => void refreshConversations(), 30_000)
    const quotaTimer = window.setInterval(() => void refreshQuota(), 60_000)
    return () => {
      window.clearInterval(healthTimer)
      window.clearInterval(historyTimer)
      window.clearInterval(quotaTimer)
      controller.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!streaming) void refreshQuota()
  }, [streaming])

  useEffect(() => {
    let cancelled = false
    if (streaming) return () => { cancelled = true }
    if (selectedId) {
      void apiFetch<ConversationContext>(`conversations/${encodeURIComponent(selectedId)}/context`)
        .then((result) => { if (!cancelled) setContext(result) })
        .catch(() => { if (!cancelled) setContext(null) })
    } else if (activeModel) {
      void apiFetch<{ limit: number | null }>(`auth/copilot/context-limit?model=${encodeURIComponent(activeModel)}`)
        .then((result) => { if (!cancelled) setContext({ estimated_tokens: 0, limit: result.limit, source: null }) })
        .catch(() => { if (!cancelled) setContext({ estimated_tokens: 0, limit: null, source: null }) })
    } else {
      setContext({ estimated_tokens: 0, limit: null, source: null })
    }
    return () => { cancelled = true }
  }, [selectedId, streaming, activeModel])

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
      if (id !== selectedId) setContext(null)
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
    if (selectedId) setContext({ estimated_tokens: 0, limit: null, source: null })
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

  async function sendMessage(value = draft, toolDecisions?: ToolDecision[], resumeAssistantId?: string, newConversation = false) {
    const text = value.trim()
    if ((!text && !toolDecisions?.length) || streaming) return
    if (toolDecisions?.length && !selectedId) {
      setError('Cette approbation ne peut pas être reprise sans conversation active.')
      return
    }
    const model = newConversation ? settings?.model ?? chatModel : activeModel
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
          conversation_id: newConversation ? null : selectedId,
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

  function toggleSidebar() {
    setCollapsed((current) => {
      localStorage.setItem('sidebar-collapsed', current ? '0' : '1')
      return !current
    })
  }

  function stopStream() {
    controller.current?.abort()
    controller.current = null
    setStreaming(false)
  }

  function analyzeAlert(organization: string, alert: GrafanaAlert) {
    const escapeMarkdown = (value: string) => value.replace(/[\\`*_[\]<>]/g, '\\$&').replace(/\r?\n/g, '\n  ')
    const alertName = alert.labels.alertname || t('alertUnnamed')
    const fields = [
      `- ${t('alertNameLabel')} : ${escapeMarkdown(alertName)}`,
      `- ${t('alertOrganizationLabel')} : ${escapeMarkdown(organization)}`,
      ...(alert.source ? [`- ${t('alertSourceLabel')} : ${escapeMarkdown(alert.source)}`] : []),
      `- ${t('alertStateLabel')} : ${escapeMarkdown(alert.status.state)}`,
      ...(alert.startsAt ? [`- ${t('alertStartLabel')} : ${escapeMarkdown(alert.startsAt)}`] : []),
      ...(alert.fingerprint ? [`- ${t('alertFingerprintLabel')} : ${escapeMarkdown(alert.fingerprint)}`] : []),
    ]
    const sections = [
      [t('alertLabelsLabel'), Object.entries(alert.labels).filter(([key]) => key !== 'alertname')],
      [t('alertAnnotationsLabel'), Object.entries(alert.annotations)],
    ] as const
    const details = sections.flatMap(([title, entries]) => entries.length
      ? [`${title} :\n${entries.map(([key, value]) => `- ${escapeMarkdown(key)} : ${escapeMarkdown(value)}`).join('\n')}`]
      : [])
    const prompt = [t('alertAnalysisPrompt'), fields.join('\n'), ...details].join('\n\n')
    newInvestigation()
    void sendMessage(prompt, undefined, undefined, true)
  }

  return <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
    <Sidebar
      mobileMenu={mobileMenu}
      setMobileMenu={setMobileMenu}
      conversations={conversations}
      selectedId={selectedId}
      search={search}
      setSearch={setSearch}
      health={health}
      onSettings={onSettings}
      onAlerts={onAlerts}
      onNew={newInvestigation}
      onSelect={(id) => void selectConversation(id)}
      onRename={(conversation) => void renameConversation(conversation)}
      onRemove={(id) => void removeConversation(id)}
    />
    <main className="main-area">
      <header className="topbar">
        <div className="crumb"><button className="sidebar-toggle" onClick={toggleSidebar} title={collapsed ? t('showMenu') : t('hideMenu')} aria-label={collapsed ? t('showMenu') : t('hideMenu')}>{collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</button><b>{onAlerts ? t('alertsTitle').toUpperCase() : onSettings ? t('configuration').toUpperCase() : t('investigation').toUpperCase()}</b></div>
        <div className="topbar-right"><label className="language-picker" title={t('language')}><span className="sr-only">{t('language')}</span><select value={language} onChange={(event) => setLanguage(event.target.value as 'fr' | 'en' | 'ar')} aria-label={t('language')}><option value="fr">Français</option><option value="en">English</option><option value="ar">العربية</option></select></label><div className={`topbar-quota ${quotaUsedPercent !== null && quotaUsedPercent > 80 ? 'quota-warning' : ''}`} title="Quota de requêtes premium fourni par GitHub Copilot"><span>{t('copilotQuota')}</span><strong>{quota && quotaUsedPercent !== null ? `${Math.max(0, quota.total - quota.remaining).toLocaleString(language)} / ${quota.total.toLocaleString(language)} · ${t('consumed', { count: quotaUsedPercent.toLocaleString(language, { maximumFractionDigits: 1 }) })}` : t('unavailable')}</strong></div><button className="mobile-menu" onClick={() => setMobileMenu(true)} aria-label={t('openMenu')}><Menu size={17} /></button><span className={`system-pill ${health?.holmes.status === 'up' ? 'ready' : 'waiting'}`}><i />{health?.holmes.status === 'up' ? t('systemReady') : t('reconnecting')}</span><button className="help-button" title={t('systemStatus')}><CircleHelp size={17} /></button></div>
      </header>
      {onSettings
        ? <>
          <nav className="config-sections">
            <Link to="/settings" className={!onPrompts ? 'active' : ''}>{t('configuration')}</Link>
            {(settings?.show_prompts ?? true) && <Link to="/prompts" className={onPrompts ? 'active' : ''}>{t('promptsContexts')}</Link>}
          </nav>
          {onPrompts
            ? <PromptsPage enabled={settings?.show_prompts ?? true} />
            : <SettingsPage settings={settings} updateSettings={setSettings} copilotConnected={health?.copilot ?? false} refreshHealth={refreshHealth} onCopilotDisconnect={() => { quotaRequest.current += 1; setQuota(null) }} />}
        </>
        : onAlerts ? <AlertsPage onAnalyze={analyzeAlert} streaming={streaming} />
          : <ChatView messages={messages} draft={draft} setDraft={setDraft} sendMessage={sendMessage} streaming={streaming} stopStream={stopStream} error={error} bottomRef={bottomRef} model={activeModel} models={settings?.models ?? []} canChooseModel={!selectedId && messages.length === 0} onModelChange={(model) => { setContext({ estimated_tokens: 0, limit: null, source: null }); setChatModel(model) }} context={context} />}
    </main>
  </div>
}

export default App
