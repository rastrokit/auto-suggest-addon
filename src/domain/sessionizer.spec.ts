import type {
  AddonObserverTimelineItem,
  TimeEntryRecordDTO,
} from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { sessionizeTimeline } from './sessionizer'
import { extractTimelineSignal } from './signal-extractor'
import { DEFAULT_AUTO_SUGGEST_CONFIG, type TimelineSignalEvent } from './types'

function makeEvent(
  itemId: string,
  title: string,
  startIso: string,
  endIso: string,
  metadata?: Readonly<Record<string, string | number | boolean>>,
): TimelineSignalEvent {
  const item: AddonObserverTimelineItem = {
    itemId,
    title,
    startedAt: startIso,
    endedAt: endIso,
    durationSeconds: Math.round((Date.parse(endIso) - Date.parse(startIso)) / 1000),
    availableActions: [],
    metadata,
  }

  const signal = extractTimelineSignal('git-watcher', 'Git Watcher', item)

  if (signal === null) {
    throw new Error(`Invalid test event: ${itemId}`)
  }

  return signal
}

describe('sessionizeTimeline', () => {
  it('groups nearby events into a single block and ignores micro-blocks', () => {
    const events = [
      makeEvent('e1', 'Commit feat/auth #81249', '2026-12-17T09:00:00.000Z', '2026-12-17T09:10:00.000Z'),
      makeEvent('e2', 'Push feat/auth', '2026-12-17T09:15:00.000Z', '2026-12-17T09:30:00.000Z'),
      makeEvent('e3', 'Quick check', '2026-12-17T11:00:00.000Z', '2026-12-17T11:02:00.000Z'),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-17',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(1)
    expect(blocks[0].durationSeconds).toBe(1800)
    expect(blocks[0].explicitTaskIds).toEqual(['81249'])
  })

  it('splits blocks on conflicting explicit task IDs', () => {
    const events = [
      makeEvent('e1', 'Fix #101', '2026-12-17T09:00:00.000Z', '2026-12-17T09:20:00.000Z'),
      makeEvent('e2', 'Fix #202', '2026-12-17T09:22:00.000Z', '2026-12-17T09:40:00.000Z'),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-17',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(2)
    expect(blocks[0].explicitTaskIds).toEqual(['101'])
    expect(blocks[1].explicitTaskIds).toEqual(['202'])
  })

  it('subtracts idle intervals and existing time entries', () => {
    const events = [
      makeEvent('e1', 'Working on auth', '2026-12-17T09:00:00.000Z', '2026-12-17T10:00:00.000Z'),
    ]

    const existingEntry = {
      id: 'te-1',
      taskId: '101',
      timeSpentSeconds: 900,
      status: 'finished',
      source: 'manual',
      startDate: '2026-12-17T09:00:00.000Z',
      endDate: '2026-12-17T09:15:00.000Z',
      createdAt: '2026-12-17T09:15:00.000Z',
      updatedAt: '2026-12-17T09:15:00.000Z',
    } as unknown as TimeEntryRecordDTO

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-17',
      events,
      idleIntervals: [
        {
          startedAt: '2026-12-17T09:45:00.000Z',
          endedAt: '2026-12-17T10:00:00.000Z',
          durationSeconds: 900,
        },
      ],
      existingEntries: [existingEntry],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(1)
    expect(blocks[0].startedAt).toBe('2026-12-17T09:15:00.000Z')
    expect(blocks[0].endedAt).toBe('2026-12-17T09:45:00.000Z')
    expect(blocks[0].durationSeconds).toBe(1800)
  })
})
