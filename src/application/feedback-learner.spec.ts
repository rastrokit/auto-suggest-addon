import type { TimeEntryRecordDTO } from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { createEmptyMemoryState } from '../domain/types'
import { reconcileFeedback } from './feedback-learner'

describe('reconcileFeedback', () => {
  it('reinforces context weights when user accepts a suggestion', () => {
    const state = {
      ...createEmptyMemoryState(),
      publishedSuggestions: [
        {
          entryId: 'sug-1',
          commandId: 'cmd-1',
          issueKey: 'ws-1:2026-12-17:81249',
          workspaceId: 'ws-1',
          date: '2026-12-17',
          taskId: '81249',
          contextKeys: ['repo:metric'],
          createdAt: '2026-12-17T10:00:00.000Z',
        },
      ],
    }

    const acceptedEntry = {
      id: 'sug-1',
      taskId: '81249',
      timeSpentSeconds: 1800,
      status: 'finished',
      source: 'addon',
      createdAt: '2026-12-17T10:00:00.000Z',
      updatedAt: '2026-12-17T10:05:00.000Z',
    } as unknown as TimeEntryRecordDTO

    const next = reconcileFeedback(state, [acceptedEntry])

    expect(next.publishedSuggestions).toHaveLength(0)
    expect(next.contextWeights['repo:metric']['81249']).toBe(1)
  })

  it('marks dismissed issues when suggestion is deleted by the user', () => {
    const state = {
      ...createEmptyMemoryState(),
      contextWeights: {
        'repo:metric': { '81249': 1 },
      },
      publishedSuggestions: [
        {
          entryId: 'sug-1',
          commandId: 'cmd-1',
          issueKey: 'ws-1:2026-12-17:81249',
          workspaceId: 'ws-1',
          date: '2026-12-17',
          taskId: '81249',
          contextKeys: ['repo:metric'],
          createdAt: '2026-12-17T10:00:00.000Z',
        },
      ],
    }

    const next = reconcileFeedback(state, [])

    expect(next.publishedSuggestions).toHaveLength(0)
    expect(next.dismissedIssueKeys).toContain('ws-1:2026-12-17:81249')
    expect(next.contextWeights['repo:metric']['81249']).toBe(0.5)
  })
})
