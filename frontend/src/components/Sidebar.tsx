import { Bell, FilePlus2, MessageSquareText, Pencil, Search, Settings2, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useTranslation } from '../i18n'
import type { Conversation, Health } from '../types'

export function timeAgo(value: string, language: 'fr' | 'en' | 'ar' = 'fr', justNow = 'à l’instant', minutes = 'il y a {count} min', hours = 'il y a {count} h') {
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime())
  if (!Number.isFinite(elapsed)) return justNow
  if (elapsed < 60_000) return justNow
  if (elapsed < 3_600_000) return minutes.replace('{count}', Math.floor(elapsed / 60_000).toString())
  if (elapsed < 86_400_000) return hours.replace('{count}', Math.floor(elapsed / 3_600_000).toString())
  return new Date(value).toLocaleDateString(language)
}

function ServiceRow({ name, state, detail }: { name: string; state?: string; detail?: string }) {
  const { t } = useTranslation()
  return <div className="service-row"><span className={`service-indicator ${state === 'up' ? 'up' : 'down'}`} /><span>{name}</span><small>{detail ?? (state === 'up' ? t('connected') : state === 'down' ? t('offline') : '...')}</small></div>
}

type SidebarProps = {
  mobileMenu: boolean
  setMobileMenu: (open: boolean) => void
  conversations: Conversation[]
  selectedId: string | null
  onSettings: boolean
  onAlerts: boolean
  search: string
  setSearch: (value: string) => void
  health: Health | null
  onNew: () => void
  onSelect: (id: string) => void
  onRename: (conversation: Conversation) => void
  onRemove: (id: string) => void
}

export function Sidebar(props: SidebarProps) {
  const { mobileMenu, setMobileMenu, conversations, selectedId, onSettings, onAlerts, search, setSearch, health, onNew, onSelect, onRename, onRemove } = props
  const { t, language } = useTranslation()
  return <>
    {mobileMenu && <button className="mobile-scrim" aria-label={t('closeMenu')} onClick={() => setMobileMenu(false)} />}
    <aside className={`sidebar ${mobileMenu ? 'mobile-open' : ''}`}>
      <Link to="/" className="brand" onClick={onNew} aria-label={`${t('brand')} — ${t('newInvestigation')}`}>
        <img src="./brand/holmes-logo.svg" alt={t('brand')} />
      </Link>
      <button className="new-investigation" onClick={onNew}><FilePlus2 size={16} /><span>{t('newInvestigation')}</span><kbd>⌘ K</kbd></button>
      <Link to="/alerts" onClick={() => setMobileMenu(false)} className={`alerts-nav ${onAlerts ? 'active' : ''}`}><Bell size={16} />{t('alertsTitle')}</Link>
      <label className="search-box"><Search size={15} /><input placeholder={t('search')} value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>/</kbd></label>
      <div className="history-heading"><span>{t('history')}</span><span>{conversations.length.toString().padStart(2, '0')}</span></div>
      <div className="conversation-list">
        {conversations.map((conversation) => <div key={conversation.id} className={`conversation-row ${selectedId === conversation.id && !onSettings && !onAlerts ? 'selected' : ''}`}>
          <button className="conversation-open" onClick={() => onSelect(conversation.id)}>
            <MessageSquareText size={15} /><span className="conversation-title">{conversation.title}</span><small>{timeAgo(conversation.updated_at, language, t('justNow'), t('minutesAgo'), t('hoursAgo'))}</small>
          </button>
          <div className="conversation-actions">
            <button title={t('rename')} aria-label={t('rename')} onClick={() => onRename(conversation)}><Pencil size={13} /></button>
            <button title={t('delete')} aria-label={t('delete')} onClick={() => onRemove(conversation.id)}><Trash2 size={13} /></button>
          </div>
        </div>)}
        {!conversations.length && <div className="history-empty">{t('historyEmpty')}</div>}
      </div>
      <div className="sidebar-bottom">
        <div className="connection-title"><span>{t('connections')}</span><span className="live-dot" /></div>
        <ServiceRow name="HolmesGPT" state={health?.holmes.status} detail={health?.holmes.http_status ? `HTTP ${health.holmes.http_status}` : undefined} />
        <ServiceRow name="GitHub Copilot" state={health?.copilot ? 'up' : health ? 'down' : undefined} />
        <div className="sidebar-footer"><span>SQLite <b className={health?.sqlite === 'up' ? 'text-mint' : 'text-muted'}>{health?.sqlite ?? '...'}</b></span><Link to="/settings" onClick={() => setMobileMenu(false)} className={onSettings ? 'settings-link active' : 'settings-link'}><Settings2 size={15} />{t('configuration')}</Link></div>
      </div>
    </aside>
  </>
}
