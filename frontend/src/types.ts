export type ToolStep = {
  id?: string | null
  name: string
  status: 'running' | 'complete' | 'error' | 'approval_required' | 'approved' | 'denied'
  start?: unknown
  result?: unknown
  approval?: PendingApproval
  startedAt?: number
  endedAt?: number
}

export type PendingApproval = {
  tool_call_id: string
  tool_name: string
  description: string
  params: unknown
}

export type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  tool_calls?: ToolStep[]
  created_at?: string
}

export type Conversation = {
  id: string
  title: string
  model: string
  created_at: string
  updated_at: string
  messages?: Message[]
}

export type Health = {
  status: string
  sqlite: 'up' | 'down'
  holmes: { status: 'up' | 'down'; http_status?: number }
  copilot: boolean
}

export type ConversationContext = {
  estimated_tokens: number | null
  limit: number | null
  source: 'history' | 'messages' | null
}

export type CopilotQuota = {
  kind: 'premium_requests'
  total: number
  remaining: number
  percent_remaining: number
  reset_date: string | null
}

export type MCPServer = {
  name: string
  description: string
  url: string
  mode: string
}

export type ToolSet = {
  name: string
  enabled: boolean | null
}

export type AppSettings = {
  model: string
  models: string[]
  holmes_url: string
  mcp_servers: MCPServer[]
  toolsets: ToolSet[]
  show_prompts: boolean
}
