import { describe, expect, it } from 'vitest'
import {
  buildSideChatTranscriptShellHtml,
  renderSideChatMarkdownFragment,
  renderSideChatMessagesHtml
} from './side-chat-markdown-html'

describe('side-chat-markdown-html', () => {
  it('embeds selection tracking, LaTeX source extraction, and clear/select-all hooks in the WebView shell', () => {
    const shell = buildSideChatTranscriptShellHtml({
      bgBase: '#fff',
      bgElevated: '#f5f5f5',
      bgSurface: '#eee',
      borderSubtle: '#ddd',
      textPrimary: '#111',
      textSecondary: '#444',
      textMuted: '#777',
      accent: '#2563eb',
      accentText: '#fff',
      isDark: false
    })

    expect(shell).toContain("type: 'selectionChange'")
    expect(shell).toContain('__orcaSideChatClearSelection')
    expect(shell).toContain('__orcaSideChatSelectAll')
    expect(shell).toContain('data-math-source')
  })

  it('renders inline and display KaTeX MathML, fenced code blocks, and escapes raw HTML', () => {
    const html = renderSideChatMarkdownFragment(
      [
        'Inline $E = mc^2$ and \\(\\alpha + \\beta\\).',
        '',
        '$$',
        '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
        '$$',
        '',
        '```ts',
        'const x = 1 < 2',
        '```',
        '',
        '<script>alert(1)</script>'
      ].join('\n')
    )

    expect(html).toContain('<math')
    expect(html).toContain('data-math-source="E = mc^2"')
    expect(html).toContain('data-math-source="\\alpha + \\beta"')
    expect(html).toContain('class="math-block"')
    expect(html).toContain('class="code-card"')
    expect(html).toContain('data-copy-code="1"')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('renders streaming indicator and empty state cleanly', () => {
    const empty = renderSideChatMessagesHtml([], {
      emptyTitle: 'Empty',
      emptySubtitle: 'Ask away',
      workingLabel: 'Thinking',
      isWorking: false
    })
    expect(empty).toContain('Empty')

    const live = renderSideChatMessagesHtml(
      [
        { id: 'u1', role: 'user', markdown: '> quoted\n\nwhy?' },
        { id: 'a1', role: 'assistant', markdown: 'Because $a^2+b^2=c^2$', streaming: true }
      ],
      {
        emptyTitle: 'Empty',
        emptySubtitle: 'Ask away',
        workingLabel: 'Thinking',
        isWorking: true
      }
    )
    expect(live).toContain('bubble-user')
    expect(live).toContain('stream-dot')
    expect(live).toContain('<math')
  })
})
