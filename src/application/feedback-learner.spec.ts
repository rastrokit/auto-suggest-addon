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

    const next = reconcileFeedback(state, [acceptedEntry], '2026-12-17')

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

    const next = reconcileFeedback(state, [], '2026-12-17')

    expect(next.publishedSuggestions).toHaveLength(0)
    expect(next.dismissedIssueKeys).toContain('ws-1:2026-12-17:81249')
    expect(next.contextWeights['repo:metric']['81249']).toBe(0.5)
  })

  it('keeps pending suggestions, reinforces user-reassigned tasks, and caps dismissed history', () => {
    const manyDismissed = Array.from({ length: 500 }, (_, i) => `old-key-${i}`)
    const state = {
      ...createEmptyMemoryState(),
      contextWeights: {
        'repo:metric': { '81249': 0.2 },
      },
      dismissedIssueKeys: manyDismissed,
      publishedSuggestions: [
        {
          entryId: 'sug-pending',
          commandId: 'cmd-p',
          issueKey: 'ws-1:2026-12-17:900',
          workspaceId: 'ws-1',
          date: '2026-12-17',
          taskId: '900',
          contextKeys: ['repo:metric'],
          createdAt: '2026-12-17T10:00:00.000Z',
        },
        {
          entryId: 'sug-reassigned',
          commandId: 'cmd-r',
          issueKey: 'ws-1:2026-12-17:81249',
          workspaceId: 'ws-1',
          date: '2026-12-17',
          taskId: '81249',
          contextKeys: ['repo:metric', 'branch:feat'],
          createdAt: '2026-12-17T10:00:00.000Z',
        },
        {
          entryId: 'sug-no-task-accepted',
          commandId: 'cmd-n',
          issueKey: 'ws-1:2026-12-17:901',
          workspaceId: 'ws-1',
          date: '2026-12-17',
          taskId: '901',
          contextKeys: ['repo:other'],
          createdAt: '2026-12-17T10:00:00.000Z',
        },
        {
          entryId: 'sug-dismissed-missing-weight',
          commandId: 'cmd-d',
          issueKey: 'ws-1:2026-12-17:902',
          workspaceId: 'ws-1',
          date: '2026-12-17',
          taskId: '902',
          contextKeys: ['repo:unseen'],
          createdAt: '2026-12-17T10:00:00.000Z',
        },
      ],
    }

    const entries = [
      { id: 'sug-pending', status: 'suggestion' } as unknown as TimeEntryRecordDTO,
      { id: 'sug-reassigned', status: 'finished', taskId: '99999' } as unknown as TimeEntryRecordDTO,
      { id: 'sug-no-task-accepted', status: 'finished', taskId: '' } as unknown as TimeEntryRecordDTO,
    ]

    const next = reconcileFeedback(state, entries, '2026-12-17')

    expect(next.publishedSuggestions).toHaveLength(1)
    expect(next.publishedSuggestions[0].entryId).toBe('sug-pending')
    expect(next.contextWeights['repo:metric']['99999']).toBe(1)
    expect(next.contextWeights['repo:metric']['81249']).toBeUndefined()
    expect(next.contextWeights['repo:other']['901']).toBe(1)
    expect(next.dismissedIssueKeys).toHaveLength(500)
    expect(next.dismissedIssueKeys).toContain('ws-1:2026-12-17:902')
  })

  it('ignores published suggestions from other dates when reconciling a specific target date', () => {
    const state = {
      ...createEmptyMemoryState(),
      contextWeights: {
        'repo:metric': { '81419': 2 },
      },
      publishedSuggestions: [
        {
          entryId: 'sug-today',
          commandId: 'cmd-today',
          issueKey: 'ws-1:2026-12-19:81419',
          workspaceId: 'ws-1',
          date: '2026-12-19',
          taskId: '81419',
          contextKeys: ['repo:metric'],
          createdAt: '2026-12-19T10:00:00.000Z',
        },
        {
          entryId: 'sug-yesterday-deleted',
          commandId: 'cmd-yest',
          issueKey: 'ws-1:2026-12-18:76597',
          workspaceId: 'ws-1',
          date: '2026-12-18',
          taskId: '76597',
          contextKeys: ['repo:metric'],
          createdAt: '2026-12-18T10:00:00.000Z',
        },
      ],
    }

    const next = reconcileFeedback(state, [], '2026-12-18')

    expect(next.dismissedIssueKeys).toEqual(['ws-1:2026-12-18:76597'])
    expect(next.publishedSuggestions).toHaveLength(1)
    expect(next.publishedSuggestions[0].entryId).toBe('sug-today')
    expect(next.contextWeights['repo:metric']['81419']).toBe(2)
  })
})
