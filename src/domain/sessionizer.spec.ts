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

  it('excludes entertainment noise event text from mixed work blocks unless explicitly anchored', () => {
    const events = [
      makeEvent(
        'e-ide',
        'VS Code — oauth-login.ts',
        '2026-12-17T14:00:00.000Z',
        '2026-12-17T14:15:00.000Z',
      ),
      makeEvent(
        'e-yt',
        'chrome — CHARLES FOI ROUBADO NA PESAGEM! - YouTube - Google Chrome',
        '2026-12-17T14:16:00.000Z',
        '2026-12-17T14:22:00.000Z',
      ),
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
    expect(blocks[0].combinedText).toContain('oauth-login.ts')
    expect(blocks[0].combinedText.toLowerCase()).not.toContain('pesagem')
    expect(blocks[0].combinedText.toLowerCase()).not.toContain('youtube')
  })

  it('excludes entertainment noise detected via subtitle or youtu.be URL', () => {
    const events = [
      makeEvent(
        'e-ide',
        'VS Code — auth-controller.ts',
        '2026-12-17T14:00:00.000Z',
        '2026-12-17T14:15:00.000Z',
      ),
      extractTimelineSignal('window-watcher', 'Window Watcher', {
        itemId: 'e-sub-yt',
        title: 'chrome — PESAGEM OFICIAL',
        subtitle: 'youtu.be/abc123',
        startedAt: '2026-12-17T14:16:00.000Z',
        endedAt: '2026-12-17T14:22:00.000Z',
        durationSeconds: 360,
        availableActions: [],
      }) as TimelineSignalEvent,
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
    expect(blocks[0].combinedText).toContain('auth-controller.ts')
    expect(blocks[0].combinedText.toLowerCase()).not.toContain('pesagem')
  })

  it('ignores unanchored late-night blocks (00:00-05:59 local) without punch marks', () => {
    const startIso = new Date(2026, 11, 17, 1, 10, 0).toISOString()
    const endIso = new Date(2026, 11, 17, 1, 40, 0).toISOString()
    const events = [
      makeEvent('e-late', 'chrome — Rastro workflow', startIso, endIso),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-17',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: { dayStatus: 'normal', marks: [] },
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(0)
  })

  it('ignores unanchored weekend blocks when punchDay has no marks', () => {
    const startIso = new Date(2026, 11, 19, 10, 0, 0).toISOString()
    const endIso = new Date(2026, 11, 19, 10, 30, 0).toISOString()
    const events = [
      makeEvent('e-sat', 'Antigravity — configurando modulo dashboard', startIso, endIso),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-19',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: { dayStatus: 'normal', marks: [] },
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(0)
  })

  it('ignores 02:00 AM unanchored block even when punchDay has normal daytime 09:00-18:00 marks', () => {
    const lateStartIso = new Date(2026, 11, 18, 2, 0, 0).toISOString()
    const lateEndIso = new Date(2026, 11, 18, 2, 30, 0).toISOString()
    const events = [
      makeEvent('e-late-2', 'chrome — navegacao madrugada', lateStartIso, lateEndIso),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-18',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: {
        dayStatus: 'normal',
        marks: [
          { timestamp: new Date(2026, 11, 18, 9, 0, 0).toISOString(), kind: 'clock_in' },
          { timestamp: new Date(2026, 11, 18, 18, 0, 0).toISOString(), kind: 'clock_out' },
        ],
      },
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(0)
  })

  it('keeps explicitly anchored blocks even late at night or on unworked weekends', () => {
    const lateStartIso = new Date(2026, 11, 19, 2, 0, 0).toISOString()
    const lateEndIso = new Date(2026, 11, 19, 2, 30, 0).toISOString()
    const events = [
      makeEvent('e-hotfix', 'Hotfix #81249 producao', lateStartIso, lateEndIso),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-19',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: { dayStatus: 'normal', marks: [] },
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(1)
    expect(blocks[0].explicitTaskIds).toEqual(['81249'])
  })

  it('keeps weekend unanchored blocks when the user actually clocked in', () => {
    const satStartIso = new Date(2026, 11, 19, 10, 0, 0).toISOString()
    const satEndIso = new Date(2026, 11, 19, 10, 30, 0).toISOString()
    const events = [
      makeEvent('e-sat-work', 'VS Code — auth-service.ts', satStartIso, satEndIso),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-19',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: {
        dayStatus: 'normal',
        marks: [
          { timestamp: new Date(2026, 11, 19, 9, 0, 0).toISOString(), kind: 'clock_in' },
        ],
      },
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(1)
  })

  it('handles empty inputs, off days, breaks, active timers, shared explicit IDs, and weekend manual work', () => {
    expect(
      sessionizeTimeline({
        workspaceId: 'ws-1',
        date: '2026-12-17',
        events: [],
        idleIntervals: [],
        existingEntries: [],
        activeTimer: null,
        punchDay: null,
        config: DEFAULT_AUTO_SUGGEST_CONFIG,
      }),
    ).toEqual([])

    const ev = makeEvent(
      'e1',
      'Commit #81249',
      '2026-12-17T09:00:00.000Z',
      '2026-12-17T09:30:00.000Z',
    )

    expect(
      sessionizeTimeline({
        workspaceId: 'ws-1',
        date: '2026-12-17',
        events: [ev],
        idleIntervals: [],
        existingEntries: [],
        activeTimer: null,
        punchDay: { dayStatus: 'off_day', marks: [] },
        config: DEFAULT_AUTO_SUGGEST_CONFIG,
      }),
    ).toEqual([])

    const sameExplicitA = makeEvent(
      'ea',
      'Fix #101',
      '2026-12-17T08:00:00.000Z',
      '2026-12-17T09:30:00.000Z',
    )
    const sameExplicitB = makeEvent(
      'eb',
      'Push #101 #102',
      '2026-12-17T09:31:00.000Z',
      '2026-12-17T10:30:00.000Z',
    )

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-17',
      events: [sameExplicitA, sameExplicitB],
      idleIntervals: [
        { startedAt: 'bad', endedAt: 'bad', durationSeconds: 0 },
        {
          startedAt: '2026-12-17T08:20:00.000Z',
          endedAt: '2026-12-17T08:35:00.000Z',
          durationSeconds: 900,
        },
      ],
      existingEntries: [
        { id: 'no-dates' } as unknown as TimeEntryRecordDTO,
        {
          id: 'overlap-idle',
          startDate: '2026-12-17T08:30:00.000Z',
          endDate: '2026-12-17T08:40:00.000Z',
        } as unknown as TimeEntryRecordDTO,
      ],
      activeTimer: {
        status: 'running',
        elapsedSeconds: 300,
      } as unknown as NonNullable<Parameters<typeof sessionizeTimeline>[0]['activeTimer']>,
      punchDay: {
        dayStatus: 'normal',
        marks: [
          { timestamp: 'invalid', kind: 'clock_in' },
          { timestamp: '2026-12-17T09:00:00.000Z', kind: 'break_start' },
          { timestamp: '2026-12-17T09:20:00.000Z', kind: 'break_end' },
        ],
      },
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks.length).toBeGreaterThanOrEqual(2)

    const satStartIso = new Date(2026, 11, 19, 10, 0, 0).toISOString()
    const satEndIso = new Date(2026, 11, 19, 10, 30, 0).toISOString()
    const satBlocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-19',
      events: [makeEvent('esat', 'VS Code — auth-service.ts', satStartIso, satEndIso)],
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
      hasManualEntriesOnDate: true,
    })
    expect(satBlocks).toHaveLength(1)

    // Gap between two events inside maxGapMinutes covered by nothing yields segmentEvents.length === 0 when blocked covers events
    const gapBlocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-17',
      events: [
        makeEvent('g1', 'Task A', '2026-12-17T12:00:00.000Z', '2026-12-17T12:02:00.000Z'),
        makeEvent('g2', 'Task B', '2026-12-17T12:12:00.000Z', '2026-12-17T12:14:00.000Z'),
      ],
      idleIntervals: [
        { startedAt: '2026-12-17T12:00:00.000Z', endedAt: '2026-12-17T12:03:00.000Z', durationSeconds: 180 },
        { startedAt: '2026-12-17T12:11:00.000Z', endedAt: '2026-12-17T12:14:00.000Z', durationSeconds: 180 },
      ],
      existingEntries: [],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })
    expect(gapBlocks).toEqual([])

    // Night-shift punch coverage allows late-night block on Sunday
    const nightStart = new Date(2026, 11, 20, 2, 0, 0).toISOString()
    const nightEnd = new Date(2026, 11, 20, 2, 30, 0).toISOString()
    const nightPunch = new Date(2026, 11, 20, 1, 30, 0).toISOString()
    const nightBlocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-20',
      events: [makeEvent('n1', 'Night shift deploy', nightStart, nightEnd)],
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: {
        dayStatus: 'normal',
        marks: [{ timestamp: nightPunch, kind: 'clock_in' }],
      },
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })
    expect(nightBlocks).toHaveLength(1)

    // Late night unanchored with punchDay: null
    const nullPunchLate = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-17',
      events: [
        makeEvent(
          'nl1',
          'chrome — late night browsing',
          new Date(2026, 11, 17, 2, 0, 0).toISOString(),
          new Date(2026, 11, 17, 2, 20, 0).toISOString(),
        ),
      ],
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })
    expect(nullPunchLate).toEqual([])
  })

  it('ignores ephemeral or passive 0s explicit task ID mentions while keeping sustained mentions', () => {
    const events = [
      makeEvent(
        'e-tab-1',
        'chrome — Funcionalidade #81290 - SPED',
        '2026-12-18T14:00:00.000Z',
        '2026-12-18T14:00:12.000Z',
      ),
      makeEvent(
        'e-tab-2',
        'chrome — Funcionalidade #81290 - SPED',
        '2026-12-18T14:01:00.000Z',
        '2026-12-18T14:01:10.000Z',
      ),
      makeEvent(
        'e-commit-0s',
        'repo — #81543 - Corrige menu Hangfire',
        '2026-12-18T14:02:00.000Z',
        '2026-12-18T14:02:00.000Z',
      ),
      makeEvent(
        'e-editor',
        'VS Code — speds-core.ts',
        '2026-12-18T14:02:05.000Z',
        '2026-12-18T14:15:00.000Z',
      ),
    ]

    const blocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-18',
      events,
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(blocks).toHaveLength(1)
    expect(blocks[0].explicitTaskIds).toEqual([])
    expect(blocks[0].combinedText).toContain('speds-core.ts')
    expect(blocks[0].combinedText).not.toContain('Hangfire')
    expect(blocks[0].combinedText).not.toContain('81290')

    const sustainedBlocks = sessionizeTimeline({
      workspaceId: 'ws-1',
      date: '2026-12-18',
      events: [
        makeEvent(
          'e-real-1',
          'chrome — Merge request #76597',
          '2026-12-18T15:00:00.000Z',
          '2026-12-18T15:05:00.000Z',
        ),
      ],
      idleIntervals: [],
      existingEntries: [],
      activeTimer: null,
      punchDay: null,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    expect(sustainedBlocks).toHaveLength(1)
    expect(sustainedBlocks[0].explicitTaskIds).toEqual(['76597'])
  })
})
