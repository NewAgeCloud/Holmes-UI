export type ToolStep = {
  id?: string | null
  name: string
  status: 'running' | 'complete' | 'error'
  start?: unknown
  result?: unknown
  startedAt?: number
  endedAt?: number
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

export type MCPServer = {
  name: string
  description: string
  url: string
  mode: string
}

export type AppSettings = {
  model: string
  models: string[]
  holmes_url: string
  mcp_servers: MCPServer[]
}
