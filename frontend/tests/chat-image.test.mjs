import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom' })
const { ChatView } = await server.ssrLoadModule('/src/components/ChatView.tsx')
after(() => server.close())

function renderMessage(content, toolCalls) {
  return renderToStaticMarkup(React.createElement(ChatView, {
    messages: [{ id: 'message', role: 'assistant', content, tool_calls: toolCalls }],
    draft: '', setDraft() {}, sendMessage() {}, streaming: false, stopStream() {},
    error: '', bottomRef: { current: null }, model: '', models: [], canChooseModel: false,
    onModelChange() {}, context: null,
  }))
}

test('renders a tool image from the matching nested result', () => {
  const toolCalls = [{
    id: 'tool-1', name: 'grafana_infra__get_panel_image', status: 'complete',
    result: { result: { images: [{ data: 'aW1hZ2U=', mimeType: 'image/png' }] } },
  }]
  const html = renderMessage('![Panel](tool-image://tool-1)', toolCalls)
  assert.match(html, /<img[^>]*src="data:image\/png;base64,aW1hZ2U="[^>]*alt="Panel"|<img[^>]*alt="Panel"[^>]*src="data:image\/png;base64,aW1hZ2U="/)
})

test('does not use another tool image or allow unsafe links', () => {
  const toolCalls = [{
    id: 'other', name: 'tool', status: 'complete',
    result: { images: [{ data: 'aW1hZ2U=', mimeType: 'image/png' }] },
  }]
  const html = renderMessage('![Missing](tool-image://tool-1) [bad](javascript:alert)', toolCalls)
  assert.doesNotMatch(html, /data:image\/png;base64/)
  assert.doesNotMatch(html, /href="javascript:/)
})