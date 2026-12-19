import type { AddonObserverTimelineItem } from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { extractTimelineSignal } from './signal-extractor'

describe('extractTimelineSignal', () => {
  it('returns null when timestamps are invalid or endedAt precedes startedAt', () => {
    const invalidItem: AddonObserverTimelineItem = {
      itemId: 'bad-1',
      title: 'Invalid date',
      startedAt: 'not-a-date',
      endedAt: '2026-12-17T10:00:00.000Z',
      durationSeconds: 0,
      availableActions: [],
    }

    const invertedItem: AddonObserverTimelineItem = {
      itemId: 'bad-2',
      title: 'Inverted',
      startedAt: '2026-12-17T10:05:00.000Z',
      endedAt: '2026-12-17T10:00:00.000Z',
      durationSeconds: 0,
      availableActions: [],
    }

    expect(extractTimelineSignal('ww', 'Window Watcher', invalidItem)).toBeNull()
    expect(extractTimelineSignal('ww', 'Window Watcher', invertedItem)).toBeNull()
  })

  it('extracts explicit IDs, numeric metadata, contextKeys, and strips duration boilerplate', () => {
    const item: AddonObserverTimelineItem = {
      itemId: 'ev-1',
      title: 'Fix #81249 and PROJ-42 plus #81249 ',
      subtitle: 'Capturado (5 min 20s) review',
      startedAt: '2026-12-17T09:00:00.000Z',
      endedAt: '2026-12-17T09:10:00.000Z',
      durationSeconds: 600,
      availableActions: [],
      eventGroup: { id: 'grp-1', label: 'Code Review' },
      metadata: {
        taskId: 99001,
        issueId: '99002',
        correlationKey: 'branch #77777',
        repository: 'rastrokit/metric',
        branch: 'feat/PROJ-99',
        project: 'Metric Core',
        emptyFlag: true,
        blankString: '   ',
      },
    }

    const signal = extractTimelineSignal('gitlab', 'GitLab', item)

    expect(signal).not.toBeNull()
    expect(signal?.explicitTaskIds).toEqual([
      '81249',
      'PROJ-42',
      '99001',
      '99002',
      '77777',
      'PROJ-99',
    ])
    expect(signal?.contextKeys).toEqual([
      'addon:gitlab',
      'group:grp-1',
      'repo:rastrokit/metric',
      'branch:feat/proj-99',
      'project:metric core',
    ])
    expect(signal?.searchText).toContain('Capturado review')
    expect(signal?.searchText).not.toContain('5 min 20s')
  })

  it('ignores whitespace-only metadata values cleanly', () => {
    const item: AddonObserverTimelineItem = {
      itemId: 'ev-2',
      title: 'Minimal event',
      startedAt: '2026-12-17T09:00:00.000Z',
      endedAt: '2026-12-17T09:01:00.000Z',
      durationSeconds: 60,
      availableActions: [],
      metadata: {
        taskId: '   ',
      },
    }

    const signal = extractTimelineSignal('ww', 'Window Watcher', item)

    expect(signal).not.toBeNull()
    expect(signal?.explicitTaskIds).toEqual([])
    expect(signal?.contextKeys).toEqual(['addon:ww'])
  })
})
