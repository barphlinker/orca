import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { buildMainChatDeltaContext } from './side-chat-main-context-sync'

function makeMsgItem(args: {
  itemId: string
  sequence: number
  role: 'user' | 'assistant'
  text: string
}): AgentJournalRenderItem {
  return {
    itemId: args.itemId,
    sequence: args.sequence,
    turnId: `turn-${args.sequence}`,
    revision: 1,
    body: {
      kind: 'message',
      role: args.role,
      blocks: [{ type: 'text', text: args.text }]
    }
  } as unknown as AgentJournalRenderItem
}

describe('side-chat-main-context-sync', () => {
  it('syncs main-chat turns added after the fork watermark and advances watermark', () => {
    const items = [
      makeMsgItem({ itemId: 'm1', sequence: 10, role: 'user', text: '旧问题' }),
      makeMsgItem({ itemId: 'm2', sequence: 11, role: 'assistant', text: '旧回答 dB，并标注“假设”。' }),
      makeMsgItem({ itemId: 'm3', sequence: 12, role: 'user', text: '算下 15 dB 信噪比下的相位噪声' }),
      makeMsgItem({
        itemId: 'm4',
        sequence: 13,
        role: 'assistant',
        text: '信噪比 15 dB 对应误差幅度 0.178。相位噪声 → 10.2°，相位抖动 φ 很小时 e^(jφ) ≈ 1 + jφ。'
      })
    ]

    const result = buildMainChatDeltaContext({
      items,
      afterMainSequence: 11,
      hasMainSelectionContext: true,
      quotedReplyId: 'm4',
      quotedSnippets: ['相位噪声 → 10.2°'],
      quotedReplyText: '信噪比 15 dB 对应误差幅度 0.178。相位噪声 → 10.2°'
    })

    expect(result.nextSyncedMainSequence).toBe(13)
    expect(result.supplementalContext).toContain('Main conversation updates after this side chat was forked/synced:')
    expect(result.supplementalContext).toContain('算下 15 dB 信噪比下的相位噪声')
    expect(result.supplementalContext).toContain('信噪比 15 dB 对应误差幅度 0.178')
    // Must not duplicate old pre-fork turns or duplicate full reply already inside delta.
    expect(result.supplementalContext).not.toContain('旧问题')
    expect(result.supplementalContext).not.toContain('Full AI reply from the main conversation')
  })

  it('returns null supplemental context when no new turns exist and quoted reply is already in inherited history', () => {
    const items = [
      makeMsgItem({ itemId: 'm1', sequence: 10, role: 'user', text: '问题' }),
      makeMsgItem({ itemId: 'm2', sequence: 11, role: 'assistant', text: '这里解释了 SNR = 15 dB 推导。' })
    ]

    const result = buildMainChatDeltaContext({
      items,
      afterMainSequence: 11,
      hasMainSelectionContext: true,
      quotedReplyId: 'm2',
      quotedSnippets: ['SNR = 15 dB 推导'],
      quotedReplyText: '这里解释了 SNR = 15 dB 推导。'
    })

    expect(result.supplementalContext).toBeNull()
    expect(result.nextSyncedMainSequence).toBe(11)
  })

  it('falls back to full quoted reply text when main history is empty or legacy watermark is missing', () => {
    const result = buildMainChatDeltaContext({
      items: [],
      afterMainSequence: undefined,
      hasMainSelectionContext: true,
      quotedReplyId: 'm9',
      quotedSnippets: ['相位噪声 → 10.2°'],
      quotedReplyText: '完整回复：前提是 15 dB SNR，因此 φ = 0.178 rad ≈ 10.2°。'
    })

    expect(result.supplementalContext).toContain('Full AI reply from the main conversation')
    expect(result.supplementalContext).toContain('前提是 15 dB SNR')
    expect(result.nextSyncedMainSequence).toBe(0)
  })

  it('does not attach reply text for plain in-drawer follow-up turns when legacy watermark is missing', () => {
    const result = buildMainChatDeltaContext({
      items: [],
      afterMainSequence: undefined,
      hasMainSelectionContext: false,
      quotedSnippets: [],
      quotedReplyText: 'stale reply'
    })

    expect(result.supplementalContext).toBeNull()
  })
})
