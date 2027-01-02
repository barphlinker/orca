import katex from 'katex'
import MarkdownIt from 'markdown-it'
import cjkFriendly from 'markdown-it-cjk-friendly'
import { quoteClaudeInsights } from '../../../../src/shared/markdown/claude-insight-quotes'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../../../../src/shared/markdown/markdown-math-rules'
import { mobileMarkdownMath } from '../../components/markdown/math/mobile-markdown-math'
import { SIDE_CHAT_WEBVIEW_CLIENT_SCRIPT } from './side-chat-webview-script'

export type SideChatRenderMessage = {
  readonly id: string
  readonly role: 'user' | 'assistant'
  readonly markdown: string
  readonly streaming?: boolean
  readonly reasoning?: string
}

export type SideChatShellTheme = {
  readonly bgBase: string
  readonly bgElevated: string
  readonly bgSurface: string
  readonly borderSubtle: string
  readonly textPrimary: string
  readonly textSecondary: string
  readonly textMuted: string
  readonly accent: string
  readonly accentText: string
  readonly isDark: boolean
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderLatexToMathMl(expr: string, displayMode: boolean): string {
  const source = expr.trim()
  if (!source) {
    return ''
  }
  try {
    const rendered = katex.renderToString(source, {
      ...MARKDOWN_MATH_KATEX_SETTINGS,
      displayMode,
      output: 'mathml',
      throwOnError: false
    })
    return displayMode
      ? `<div class="math-block" data-math-source="${escapeHtml(source)}">${rendered}</div>`
      : `<span class="math-inline" data-math-source="${escapeHtml(source)}">${rendered}</span>`
  } catch {
    const fallback = escapeHtml(source)
    return displayMode
      ? `<pre class="math-fallback"><code>${fallback}</code></pre>`
      : `<code class="math-fallback">${fallback}</code>`
  }
}

function createSideChatMarkdownEngine(): MarkdownIt {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: true
  })
    .use(cjkFriendly)
    .use(mobileMarkdownMath)

  md.renderer.rules.math_inline = (tokens, idx) => {
    const token = tokens[idx]
    return token ? renderLatexToMathMl(token.content, false) : ''
  }

  md.renderer.rules.math_block = (tokens, idx) => {
    const token = tokens[idx]
    return token ? renderLatexToMathMl(token.content, true) : ''
  }

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]
    if (!token) {
      return ''
    }
    const info = (token.info || '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
    if (info === 'math' || info === 'latex' || info === 'tex') {
      return renderLatexToMathMl(token.content, true)
    }
    const codeText = token.content
    const langLabel = info ? escapeHtml(info) : 'code'
    const encoded = escapeHtml(codeText)
    return [
      '<div class="code-card">',
      '<div class="code-header">',
      `<span class="code-lang">${langLabel}</span>`,
      '<button type="button" class="code-copy-btn" data-copy-code="1">复制</button>',
      '</div>',
      `<pre><code>${encoded}</code></pre>`,
      '</div>'
    ].join('')
  }

  const defaultLinkOpen = md.renderer.rules.link_open
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    if (token) {
      const href = token.attrGet('href') ?? ''
      if (/^javascript:/i.test(href.trim())) {
        token.attrSet('href', '#')
      }
      token.attrSet('target', '_blank')
      token.attrSet('rel', 'noopener noreferrer')
    }
    return defaultLinkOpen
      ? defaultLinkOpen(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options)
  }

  return md
}

const sideChatMd = createSideChatMarkdownEngine()

export function renderSideChatMarkdownFragment(markdown: string, growing = false): string {
  const normalized = quoteClaudeInsights(markdown ?? '', growing)
  if (!normalized.trim()) {
    return ''
  }
  return sideChatMd.render(normalized, { chatMath: true })
}

export function renderSideChatMessagesHtml(
  messages: readonly SideChatRenderMessage[],
  options: {
    readonly emptyTitle: string
    readonly emptySubtitle: string
    readonly workingLabel: string
    readonly isWorking: boolean
  }
): string {
  if (messages.length === 0) {
    return [
      '<div class="empty-state">',
      `<div class="empty-title">${escapeHtml(options.emptyTitle)}</div>`,
      `<div class="empty-subtitle">${escapeHtml(options.emptySubtitle)}</div>`,
      '</div>'
    ].join('')
  }

  const parts: string[] = []
  for (const msg of messages) {
    if (msg.role === 'user') {
      const html = renderSideChatMarkdownFragment(msg.markdown, false)
      parts.push(`<div class="msg msg-user"><div class="bubble-user">${html}</div></div>`)
    } else {
      const html = renderSideChatMarkdownFragment(msg.markdown, Boolean(msg.streaming))
      const reasoningHtml = msg.reasoning?.trim()
        ? `<details class="reasoning"><summary>思考过程</summary><div class="reasoning-body">${escapeHtml(msg.reasoning.trim())}</div></details>`
        : ''
      const streamingDot = msg.streaming ? '<span class="stream-dot"></span>' : ''
      parts.push(
        `<div class="msg msg-assistant">${reasoningHtml}<div class="prose">${html}${streamingDot}</div></div>`
      )
    }
  }

  if (options.isWorking) {
    const last = messages[messages.length - 1]
    if (!last || last.role === 'user' || !last.markdown.trim()) {
      parts.push(
        `<div class="working-row"><span class="stream-dot"></span><span>${escapeHtml(options.workingLabel)}</span></div>`
      )
    }
  }

  return parts.join('')
}

export function buildSideChatTranscriptShellHtml(theme: SideChatShellTheme): string {
  const codeBg = theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)'
  const codeHeaderBg = theme.isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'
  const userBubbleBg = theme.isDark ? 'rgba(59,130,246,0.18)' : 'rgba(37,99,235,0.11)'
  const userBubbleBorder = theme.isDark ? 'rgba(96,165,250,0.32)' : 'rgba(37,99,235,0.22)'
  const quoteBorder = theme.isDark ? 'rgba(148,163,184,0.5)' : 'rgba(100,116,139,0.45)'
  const quoteBg = theme.isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>
  :root { color-scheme: ${theme.isDark ? 'dark' : 'light'}; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: ${theme.bgBase};
    color: ${theme.textPrimary};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans SC", sans-serif;
    font-size: 14.5px;
    line-height: 1.58;
    -webkit-font-smoothing: antialiased;
    word-break: break-word;
    overflow-x: hidden;
  }
  #root {
    padding: 12px 14px 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 100vh;
  }
  .empty-state {
    margin: auto 0;
    padding: 20px 10px;
    text-align: center;
    color: ${theme.textMuted};
  }
  .empty-title {
    font-size: 14px;
    font-weight: 600;
    color: ${theme.textSecondary};
    margin-bottom: 6px;
  }
  .empty-subtitle {
    font-size: 12.5px;
    line-height: 1.5;
  }
  .msg { width: 100%; }
  .msg-user { display: flex; justify-content: flex-end; }
  .bubble-user {
    max-width: 92%;
    background: ${userBubbleBg};
    border: 1px solid ${userBubbleBorder};
    border-radius: 14px;
    padding: 9px 12px;
    font-size: 14px;
  }
  .bubble-user p:first-child, .prose p:first-child { margin-top: 0; }
  .bubble-user p:last-child, .prose p:last-child { margin-bottom: 0; }
  .prose p { margin: 0 0 10px; }
  .prose h1, .prose h2, .prose h3, .prose h4 {
    margin: 14px 0 8px;
    font-weight: 700;
    line-height: 1.35;
  }
  .prose h1 { font-size: 18px; }
  .prose h2 { font-size: 16.5px; }
  .prose h3 { font-size: 15px; }
  .prose ul, .prose ol { margin: 6px 0 10px; padding-left: 20px; }
  .prose li { margin: 3px 0; }
  .prose blockquote, .bubble-user blockquote {
    margin: 6px 0 10px;
    padding: 6px 10px;
    border-left: 3px solid ${quoteBorder};
    background: ${quoteBg};
    border-radius: 0 8px 8px 0;
    color: ${theme.textSecondary};
    font-size: 13px;
  }
  .prose code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
    padding: 1.5px 5px;
    border-radius: 5px;
    background: ${codeBg};
  }
  .code-card {
    margin: 10px 0;
    border: 1px solid ${theme.borderSubtle};
    border-radius: 10px;
    overflow: hidden;
    background: ${codeBg};
  }
  .bubble-user, .prose, .reasoning-body, .code-card pre code {
    -webkit-user-select: text;
    user-select: text;
  }
  .code-header, .code-copy-btn, .reasoning summary, .stream-dot {
    -webkit-user-select: none;
    user-select: none;
  }
  .code-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    background: ${codeHeaderBg};
    border-bottom: 1px solid ${theme.borderSubtle};
    font-size: 11.5px;
    color: ${theme.textMuted};
  }
  .code-copy-btn {
    border: 1px solid ${theme.borderSubtle};
    background: transparent;
    color: ${theme.textSecondary};
    border-radius: 6px;
    padding: 2px 8px;
    font-size: 11.5px;
    cursor: pointer;
  }
  .code-card pre {
    margin: 0;
    padding: 10px 12px;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
  .code-card pre code {
    background: transparent;
    padding: 0;
    font-size: 12.5px;
    line-height: 1.5;
    white-space: pre;
    display: block;
  }
  .prose table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0;
    font-size: 13px;
    display: block;
    overflow-x: auto;
  }
  .prose th, .prose td {
    border: 1px solid ${theme.borderSubtle};
    padding: 6px 8px;
    text-align: left;
  }
  .prose th { background: ${codeHeaderBg}; font-weight: 600; }
  .prose a { color: ${theme.accent}; text-decoration: underline; }
  .math-inline math {
    font-size: 1.04em;
    color: ${theme.textPrimary};
  }
  .math-block {
    margin: 10px 0;
    padding: 6px 4px;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    text-align: center;
  }
  .math-block math {
    font-size: 1.12em;
    color: ${theme.textPrimary};
  }
  .reasoning {
    margin-bottom: 8px;
    border: 1px solid ${theme.borderSubtle};
    border-radius: 8px;
    padding: 6px 10px;
    font-size: 12.5px;
    color: ${theme.textMuted};
    background: ${quoteBg};
  }
  .reasoning summary { cursor: pointer; font-weight: 600; }
  .reasoning-body { margin-top: 6px; white-space: pre-wrap; }
  .working-row {
    display: flex;
    align-items: center;
    gap: 8px;
    color: ${theme.textMuted};
    font-size: 13px;
    padding: 4px 2px;
  }
  .stream-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: ${theme.accent};
    margin-left: 5px;
    vertical-align: middle;
    animation: pulse 1.1s infinite ease-in-out;
  }
  @keyframes pulse {
    0%, 100% { opacity: 0.35; transform: scale(0.85); }
    50% { opacity: 1; transform: scale(1.1); }
  }
</style>
</head>
<body>
<div id="root"></div>
<script>
${SIDE_CHAT_WEBVIEW_CLIENT_SCRIPT}
</script>
</body>
</html>`
}
