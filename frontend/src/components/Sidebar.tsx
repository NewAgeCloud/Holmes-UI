import { FilePlus2, FileText, MessageSquareText, Pencil, Search, Settings2, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Conversation, Health } from '../types'

export function timeAgo(value: string) {
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime())
  if (!Number.isFinite(elapsed)) return 'à l’instant'
  if (elapsed < 60_000) return 'à l’instant'
  if (elapsed < 3_600_000) return `il y a ${Math.floor(elapsed / 60_000)} min`
  if (elapsed < 86_400_000) return `il y a ${Math.floor(elapsed / 3_600_000)} h`
  return new Date(value).toLocaleDateString()
}

function ServiceRow({ name, state, detail }: { name: string; state?: string; detail?: string }) {
  return <div className="service-row"><span className={`service-indicator ${state === 'up' ? 'up' : 'down'}`} /><span>{name}</span><small>{detail ?? (state === 'up' ? 'connecté' : state === 'down' ? 'hors ligne' : '...')}</small></div>
}

type SidebarProps = {
  mobileMenu: boolean
  setMobileMenu: (open: boolean) => void
  conversations: Conversation[]
  selectedId: string | null
  onSettings: boolean
  onPrompts: boolean
  showPrompts: boolean
  search: string
  setSearch: (value: string) => void
  health: Health | null
  onNew: () => void
  onSelect: (id: string) => void
  onRename: (conversation: Conversation) => void
  onRemove: (id: string) => void
}

export function Sidebar(props: SidebarProps) {
  const { mobileMenu, setMobileMenu, conversations, selectedId, onSettings, onPrompts, showPrompts, search, setSearch, health, onNew, onSelect, onRename, onRemove } = props
  return <>
    {mobileMenu && <button className="mobile-scrim" aria-label="Fermer le menu" onClick={() => setMobileMenu(false)} />}
    <aside className={`sidebar ${mobileMenu ? 'mobile-open' : ''}`}>
      <Link to="/" className="brand" onClick={onNew} aria-label="Holmes UI — nouvelle investigation">
        <img src="./brand/holmes-logo.svg" alt="Holmes UI — Observability Desk" />
      </Link>
      <button className="new-investigation" onClick={onNew}><FilePlus2 size={16} /><span>Nouvelle investigation</span><kbd>⌘ K</kbd></button>
      <label className="search-box"><Search size={15} /><input placeholder="Rechercher..." value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>/</kbd></label>
      <div className="history-heading"><span>HISTORIQUE</span><span>{conversations.length.toString().padStart(2, '0')}</span></div>
      <div className="conversation-list">
        {conversations.map((conversation) => <div key={conversation.id} className={`conversation-row ${selectedId === conversation.id && !onSettings && !onPrompts ? 'selected' : ''}`}>
          <button className="conversation-open" onClick={() => onSelect(conversation.id)}>
            <MessageSquareText size={15} /><span className="conversation-title">{conversation.title}</span><small>{timeAgo(conversation.updated_at)}</small>
          </button>
          <div className="conversation-actions">
            <button title="Renommer" aria-label="Renommer" onClick={() => onRename(conversation)}><Pencil size={13} /></button>
            <button title="Supprimer" aria-label="Supprimer" onClick={() => onRemove(conversation.id)}><Trash2 size={13} /></button>
          </div>
        </div>)}
        {!conversations.length && <div className="history-empty">Vos investigations apparaîtront ici.</div>}
      </div>
      <div className="sidebar-bottom">
        <div className="connection-title"><span>CONNEXIONS</span><span className="live-dot" /></div>
        <ServiceRow name="HolmesGPT" state={health?.holmes.status} detail={health?.holmes.http_status ? `HTTP ${health.holmes.http_status}` : undefined} />
        <ServiceRow name="GitHub Copilot" state={health?.copilot ? 'up' : health ? 'down' : undefined} />
        {showPrompts && <Link to="/prompts" onClick={() => setMobileMenu(false)} className={`sidebar-prompts settings-link ${onPrompts ? 'active' : ''}`}><FileText size={15} />Prompts et contextes</Link>}
        <div className="sidebar-footer"><span>SQLite <b className={health?.sqlite === 'up' ? 'text-mint' : 'text-muted'}>{health?.sqlite ?? '...'}</b></span><Link to="/settings" onClick={() => setMobileMenu(false)} className={onSettings ? 'settings-link active' : 'settings-link'}><Settings2 size={15} />Configuration</Link></div>
      </div>
    </aside>
  </>
}
