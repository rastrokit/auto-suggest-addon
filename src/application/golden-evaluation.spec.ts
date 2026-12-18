import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  type AddonContext,
  type AddonObserverTimelineItem,
  type CoreConnection,
  type CoreTask,
  Either,
  type LocalEntryInput,
  type LocalOperationIdentity,
  type TimeEntryRecordDTO,
} from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { LocalTaskMatcher } from '../domain/local-task-matcher'
import { NullSemanticScorer } from '../domain/semantic-scorer'
import { type PunchDayLike, sessionizeTimeline } from '../domain/sessionizer'
import { extractTimelineSignal } from '../domain/signal-extractor'
import {
  createEmptyMemoryState,
  DEFAULT_AUTO_SUGGEST_CONFIG,
  type TimelineSignalEvent,
} from '../domain/types'
import { IssueTrackerEngine } from './auto-suggest-engine'
import { MemoryStorageRepository } from './storage-repository'

interface GoldenTimelineSnapshot {
  readonly date: string
  readonly tracks: readonly {
    readonly addonId: string
    readonly addonName: string
    readonly totalSeconds: number
    readonly items: readonly AddonObserverTimelineItem[]
  }[]
  readonly idleIntervals: readonly {
    readonly startedAt: string
    readonly endedAt: string
    readonly durationSeconds: number
  }[]
}

interface GoldenDayFixture {
  readonly date: string
  readonly timeline: GoldenTimelineSnapshot
  readonly existingEntries: TimeEntryRecordDTO[]
  readonly punchDay: PunchDayLike | null
}

interface GoldenFixture {
  readonly workspaceId: string
  readonly tasks: CoreTask[]
  readonly days: readonly GoldenDayFixture[]
}

function loadGoldenFixture(): GoldenFixture {
  const filePath = resolve(__dirname, '../__fixtures__/golden-days.json')

  return JSON.parse(readFileSync(filePath, 'utf8')) as GoldenFixture
}

function createHarnessContext(
  fixture: GoldenFixture,
  day: GoldenDayFixture,
  existingEntriesOverride?: TimeEntryRecordDTO[],
) {
  const storageMap = new Map<string, string>()
  const createdSuggestions: Array<{
    payload: LocalEntryInput
    operation: LocalOperationIdentity
  }> = []
  const storedEntries: TimeEntryRecordDTO[] = [...(existingEntriesOverride ?? day.existingEntries)]

  const connection: CoreConnection = {
    workspaceId: fixture.workspaceId,
    connectionInstanceId: 'conn-sample-1',
    addonId: 'tracker-sample',
    connectionProfileId: 'tracker-sample',
    cardinality: 'multi',
    status: 'connected',
    identity: null,
    capabilities: ['dataSource'],
  }

  const entries = existingEntriesOverride ?? day.existingEntries

  const context = {
    core: {
      connections: {
        list: async () => Either.success([connection]),
      },
      tasks: {
        list: async () =>
          Either.success({
            tasks: fixture.tasks,
            hasMore: false,
          }),
        get: async (req: { taskId: string }) => {
          const found = fixture.tasks.find((t) => t.taskId === req.taskId)

          if (found !== undefined) {
            return Either.success(found)
          }

          return Either.success(fixture.tasks[0])
        },
        search: async (req: { search?: string }) => {
          const term = (req.search ?? '').toLowerCase()
          const matched = fixture.tasks.filter(
            (t) =>
              t.taskId.toLowerCase().includes(term) ||
              t.title.toLowerCase().includes(term),
          )

          return Either.success({
            tasks: matched,
            hasMore: false,
          })
        },
      },
      observer: {
        getTimeline: async () => Either.success(day.timeline),
      },
      timeEntries: {
        list: async () => Either.success(storedEntries),
        createSuggestion: async (
          _ws: string,
          payload: LocalEntryInput,
          operation: LocalOperationIdentity,
        ) => {
          createdSuggestions.push({ payload, operation })

          const record = {
            id: operation.entryId,
            taskId: payload.taskId,
            timeSpentSeconds: payload.timeSpentSeconds,
            status: 'suggestion',
            source: 'addon',
            startDate: payload.startDate,
            endDate: payload.endDate,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          } as unknown as TimeEntryRecordDTO

          storedEntries.push(record)

          return Either.success(record)
        },
      },
      timer: {
        getActiveEntry: async () => Either.success(null),
      },
      punch: {
        getDay: async () => Either.success(day.punchDay),
      },
    },
    host: {
      storage: {
        get: async (_scope: unknown, key: string) =>
          Either.success(storageMap.get(key) ?? null),
        set: async (_scope: unknown, key: string, value: string) => {
          storageMap.set(key, value)

          return Either.success()
        },
      },
    },
  } as unknown as AddonContext

  return { context, createdSuggestions }
}

describe('Golden Dataset Evaluation', () => {
  it('generates idempotent non-overlapping suggestions on day 2026-12-17', async () => {
    const fixture = loadGoldenFixture()
    const day17 = fixture.days.find((d) => d.date === '2026-12-17')

    expect(day17).toBeDefined()

    if (day17 === undefined) {
      return
    }

    const { context, createdSuggestions } = createHarnessContext(fixture, day17)
    const repo = new MemoryStorageRepository(context.host.storage)
    const engine = new IssueTrackerEngine(context, repo, new NullSemanticScorer())

    const startMs = performance.now()
    const first = await engine.runForWorkspace(
      fixture.workspaceId,
      DEFAULT_AUTO_SUGGEST_CONFIG,
      day17.date,
    )
    const elapsedMs = performance.now() - startMs

    expect(first.isSuccess()).toBe(true)

    if (first.isSuccess()) {
      console.info('[Golden Benchmark 2026-12-17]', {
        elapsedMs: Number(elapsedMs.toFixed(2)),
        signalsCount: first.success.signalsCount,
        evaluatedBlocks: first.success.evaluatedBlocks,
        uniqueIssuesCount: first.success.uniqueIssuesCount,
        createdCount: first.success.createdCount,
        lastError: first.success.lastError,
      })

      expect(first.success.createdCount).toBeGreaterThan(0)
      const uniqueTaskIds = new Set(createdSuggestions.map((s) => s.payload.taskId))
      expect(uniqueTaskIds.size).toBe(createdSuggestions.length)
      for (const s of createdSuggestions) {
        expect(s.payload.timeSpentSeconds).toBe(0)
        expect(s.payload.comments).toBeUndefined()
      }
    }

    const second = await engine.runForWorkspace(
      fixture.workspaceId,
      DEFAULT_AUTO_SUGGEST_CONFIG,
      day17.date,
    )

    expect(second.isSuccess()).toBe(true)
    expect(second.isSuccess() && second.success.createdCount).toBe(0)
    expect(createdSuggestions.length).toBeGreaterThan(0)
  })

  it('measures task matching accuracy against ground truth entries on day 2026-12-16', async () => {
    const fixture = loadGoldenFixture()
    const day16 = fixture.days.find((d) => d.date === '2026-12-16')

    expect(day16).toBeDefined()

    if (day16 === undefined) {
      return
    }

    const signals: TimelineSignalEvent[] = []

    for (const track of day16.timeline.tracks) {
      for (const item of track.items) {
        const signal = extractTimelineSignal(track.addonId, track.addonName, item)

        if (signal !== null) {
          signals.push(signal)
        }
      }
    }

    const startMs = performance.now()
    const blocks = sessionizeTimeline({
      workspaceId: fixture.workspaceId,
      date: day16.date,
      events: signals,
      idleIntervals: day16.timeline.idleIntervals,
      existingEntries: [],
      activeTimer: null,
      punchDay: day16.punchDay,
      config: DEFAULT_AUTO_SUGGEST_CONFIG,
    })

    const matcher = new LocalTaskMatcher(fixture.tasks, new NullSemanticScorer())
    const memory = createEmptyMemoryState()
    const predictions: Array<{
      startedAtMs: number
      endedAtMs: number
      taskId: string
      reason: string
    }> = []

    let previousTaskId: string | null = null

    for (const block of blocks) {
      const match = await matcher.matchBlock(
        block,
        memory,
        previousTaskId,
        DEFAULT_AUTO_SUGGEST_CONFIG,
      )

      if (match !== null) {
        predictions.push({
          startedAtMs: block.startedAtMs,
          endedAtMs: block.endedAtMs,
          taskId: match.task.taskId,
          reason: match.reason,
        })
        previousTaskId = match.task.taskId
      }
    }

    const elapsedMs = performance.now() - startMs

    const truthTaskIds = new Set(
      day16.existingEntries
        .map((e) => e.taskId)
        .filter((id): id is string => id !== undefined && id.length > 0),
    )

    const catalogTaskIds = new Set(fixture.tasks.map((t) => t.taskId))
    const evaluableTruthIds = Array.from(truthTaskIds).filter((id) =>
      catalogTaskIds.has(id),
    )
    const predictedTaskIds = new Set(predictions.map((p) => p.taskId))
    const dayLevelHits = evaluableTruthIds.filter((id) =>
      predictedTaskIds.has(id),
    )

    const recallPercent =
      evaluableTruthIds.length > 0
        ? Number(((dayLevelHits.length / evaluableTruthIds.length) * 100).toFixed(1))
        : 0

    console.info('[Golden Ground Truth 2026-12-16]', {
      elapsedMs: Number(elapsedMs.toFixed(2)),
      blocksGenerated: blocks.length,
      predictionsCount: predictions.length,
      evaluableTruthIds,
      predictedUniqueTasks: Array.from(predictedTaskIds),
      dayLevelHits,
      recallPercent,
    })

    expect(blocks.length).toBeGreaterThan(0)
    expect(dayLevelHits.length).toBeGreaterThan(0)
  })
})
