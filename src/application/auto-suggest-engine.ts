import { createHash } from 'node:crypto'

import {
  type AddonContext,
  type AppError,
  type CoreTask,
  Either,
  type LocalEntryInput,
  type LocalOperationIdentity,
  type TimeEntryRecordDTO,
} from '@rastrokit/sdk'

import {
  detectRecurringHabits,
  extractFrequentHistoryTaskIds,
  isExpectedWorkday,
} from '../domain/habit-detector'
import { LocalTaskMatcher } from '../domain/local-task-matcher'
import type { ISemanticScorer } from '../domain/semantic-scorer'
import { type PunchDayLike, sessionizeTimeline } from '../domain/sessionizer'
import { extractTimelineSignal } from '../domain/signal-extractor'
import {
  type AutoSuggestConfig,
  type MatchReason,
  type PublishedSuggestionRecord,
  type TimelineSignalEvent,
} from '../domain/types'
import { reconcileFeedback } from './feedback-learner'
import { MemoryStorageRepository } from './storage-repository'

const ADDON_ID = 'rastrokit-auto-suggest'
const ADDON_NAME = 'Auto Suggest'
const TASK_PAGE_LIMIT = 100
const MAX_CONTINUITY_GAP_MS = 30 * 60 * 1000
const WORKDAY_QUOTA_TOLERANCE_SECONDS = 300

function resolvePunchTargetSeconds(punchDay: PunchDayLike | null): number | null {
  if (punchDay === null || punchDay.marks.length === 0) {
    return null
  }

  let worked = 0

  if (punchDay.reportedWorkedSeconds !== undefined && punchDay.reportedWorkedSeconds > 0) {
    worked = punchDay.reportedWorkedSeconds
  }

  if (worked === 0 && punchDay.workedSeconds !== undefined && punchDay.workedSeconds > 0) {
    worked = punchDay.workedSeconds
  }

  let expected = 0

  if (punchDay.expectedWorkSeconds !== undefined && punchDay.expectedWorkSeconds > 0) {
    expected = punchDay.expectedWorkSeconds
  }

  const target = Math.max(worked, expected)

  if (target <= 0) {
    return null
  }

  return target
}

function sumLoggedSecondsOnDate(
  existingEntries: readonly TimeEntryRecordDTO[],
): number {
  let total = 0

  for (const entry of existingEntries) {
    if (entry.status !== 'suggestion') {
      total += entry.timeSpentSeconds
    }
  }

  return total
}

function filterTimedExistingEntries(
  existingEntries: readonly TimeEntryRecordDTO[],
): TimeEntryRecordDTO[] {
  const timed: TimeEntryRecordDTO[] = []

  for (const entry of existingEntries) {
    if (
      entry.status === 'suggestion' ||
      entry.startDate === undefined ||
      entry.endDate === undefined
    ) {
      continue
    }

    const startMs = Date.parse(entry.startDate)
    const endMs = Date.parse(entry.endDate)

    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      timed.push(entry)
    }
  }

  return timed
}

export interface IssueTrackerRunSummary {
  readonly workspaceId: string
  readonly date: string
  readonly createdCount: number
  readonly evaluatedBlocks: number
  readonly tasksCount: number
  readonly signalsCount: number
  readonly uniqueIssuesCount: number
  readonly lastError?: string
}

interface UniqueIssueCandidate {
  readonly task: CoreTask
  readonly activityId?: string
  readonly score: number
  readonly reason: MatchReason
  readonly firstSeenIso: string
  readonly contextKeys: readonly string[]
}

function formatLocalDate(now: Date): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

function buildLookbackDates(lookbackDays: number): string[] {
  const clamped = Math.min(7, Math.max(0, Math.floor(lookbackDays)))
  const dates: string[] = []
  const now = new Date()

  for (let offset = 0; offset <= clamped; offset += 1) {
    const target = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - offset,
    )
    dates.push(formatLocalDate(target))
  }

  return dates
}

function getLocalDayRangeIso(dateKey: string): {
  readonly startIso: string
  readonly endIso: string
} {
  const [yearStr, monthStr, dayStr] = dateKey.split('-')
  const year = Number(yearStr)
  const month = Number(monthStr) - 1
  const day = Number(dayStr)
  const start = new Date(year, month, day, 0, 0, 0, 0)
  const end = new Date(year, month, day, 23, 59, 59, 999)

  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  }
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = new Date(`${dateKey}T12:00:00.000Z`)
  base.setUTCDate(base.getUTCDate() + deltaDays)

  return base.toISOString().slice(0, 10)
}

function createDeterministicIdentity(
  issueKey: string,
  generation: number,
): LocalOperationIdentity {
  const digest = createHash('sha256')
    .update(`${ADDON_ID}:g${generation}:${issueKey}`)
    .digest('hex')
    .slice(0, 24)

  return {
    entryId: `auto-suggest-issue-${digest}`,
    commandId: `cmd-auto-suggest-issue-${digest}`,
  }
}

export class IssueTrackerEngine {
  private readonly context: AddonContext
  private readonly storageRepo: MemoryStorageRepository
  private readonly semanticScorer: ISemanticScorer

  constructor(
    context: AddonContext,
    storageRepo: MemoryStorageRepository,
    semanticScorer: ISemanticScorer,
  ) {
    this.context = context
    this.storageRepo = storageRepo
    this.semanticScorer = semanticScorer
  }

  async runForLookbackDays(
    workspaceId: string,
    config: AutoSuggestConfig,
  ): Promise<Either<AppError, IssueTrackerRunSummary>> {
    const dates = buildLookbackDates(config.lookbackDays)
    let totalCreated = 0
    let totalEvaluated = 0
    let totalSignals = 0
    let totalUniqueIssues = 0
    let lastTasksCount = 0
    let lastError: string | undefined

    for (const date of dates) {
      const result = await this.runForWorkspace(workspaceId, config, date)

      if (result.isFailure()) {
        return result.forwardFailure()
      }

      totalCreated += result.success.createdCount
      totalEvaluated += result.success.evaluatedBlocks
      totalSignals += result.success.signalsCount
      totalUniqueIssues += result.success.uniqueIssuesCount
      lastTasksCount = Math.max(lastTasksCount, result.success.tasksCount)

      if (result.success.lastError !== undefined) {
        lastError = result.success.lastError
      }
    }

    return Either.success({
      workspaceId,
      date: dates.join(','),
      createdCount: totalCreated,
      evaluatedBlocks: totalEvaluated,
      tasksCount: lastTasksCount,
      signalsCount: totalSignals,
      uniqueIssuesCount: totalUniqueIssues,
      lastError,
    })
  }

  async runForWorkspace(
    workspaceId: string,
    config: AutoSuggestConfig,
    referenceDate?: string,
  ): Promise<Either<AppError, IssueTrackerRunSummary>> {
    const date = referenceDate !== undefined ? referenceDate : formatLocalDate(new Date())

    if (!config.enabled) {
      return Either.success({
        workspaceId,
        date,
        createdCount: 0,
        evaluatedBlocks: 0,
        tasksCount: 0,
        signalsCount: 0,
        uniqueIssuesCount: 0,
      })
    }

    const connectionsResult = await this.context.core.connections.list(workspaceId, {
      capability: 'dataSource',
      scope: 'workspace',
    })

    if (connectionsResult.isFailure()) {
      return Either.success({
        workspaceId,
        date,
        createdCount: 0,
        evaluatedBlocks: 0,
        tasksCount: 0,
        signalsCount: 0,
        uniqueIssuesCount: 0,
      })
    }

    const activeConnections = connectionsResult.success.filter(
      (c) => c.status === 'connected',
    )

    if (activeConnections.length === 0) {
      return Either.success({
        workspaceId,
        date,
        createdCount: 0,
        evaluatedBlocks: 0,
        tasksCount: 0,
        signalsCount: 0,
        uniqueIssuesCount: 0,
      })
    }

    const memoryResult = await this.storageRepo.load(workspaceId)

    if (memoryResult.isFailure()) {
      return memoryResult.forwardFailure()
    }

    const dayRange = getLocalDayRangeIso(date)
    const entriesResult = await this.context.core.timeEntries.list(workspaceId, {
      startDate: dayRange.startIso,
      endDate: dayRange.endIso,
    })

    if (entriesResult.isFailure()) {
      return entriesResult.forwardFailure()
    }

    const existingEntries = entriesResult.success
    const memoryState = reconcileFeedback(memoryResult.success, existingEntries, date)

    const timelineResult = await this.context.core.observer.getTimeline({
      workspaceId,
      date,
    })

    if (timelineResult.isFailure()) {
      return timelineResult.forwardFailure()
    }

    const punchDay = await this.loadPunchDay(workspaceId, date)
    const signals: TimelineSignalEvent[] = []
    const explicitIdsInTimeline = new Set<string>()
    let maxSignalAtMs = 0

    for (const track of timelineResult.success.tracks) {
      for (const item of track.items) {
        const signal = extractTimelineSignal(track.addonId, track.addonName, item)

        if (signal !== null) {
          signals.push(signal)

          if (signal.endedAtMs > maxSignalAtMs) {
            maxSignalAtMs = signal.endedAtMs
          }

          for (const explicitId of signal.explicitTaskIds) {
            explicitIdsInTimeline.add(explicitId)
          }
        }
      }
    }

    const rawCursor = memoryState.lastProcessedByDate[date]
    const lastProcessedForDate = rawCursor !== undefined ? rawCursor : 0

    if (lastProcessedForDate > 0 && maxSignalAtMs <= lastProcessedForDate) {
      await this.storageRepo.save(workspaceId, memoryState)

      return Either.success({
        workspaceId,
        date,
        createdCount: 0,
        evaluatedBlocks: 0,
        tasksCount: 0,
        signalsCount: signals.length,
        uniqueIssuesCount: 0,
      })
    }

    const historyEntries = await this.loadRecentHistory(workspaceId, date)
    const frequentHistoryIds = extractFrequentHistoryTaskIds(historyEntries, date)
    const lookupIds = new Set<string>(explicitIdsInTimeline)

    for (const historyId of frequentHistoryIds) {
      lookupIds.add(historyId)
    }

    const tasks = await this.loadWorkspaceTasks(
      workspaceId,
      activeConnections,
      Array.from(lookupIds),
    )

    if (tasks.length === 0) {
      await this.storageRepo.save(workspaceId, memoryState)

      return Either.success({
        workspaceId,
        date,
        createdCount: 0,
        evaluatedBlocks: 0,
        tasksCount: 0,
        signalsCount: signals.length,
        uniqueIssuesCount: 0,
      })
    }

    const punchTargetSeconds = resolvePunchTargetSeconds(punchDay)
    const loggedSeconds = sumLoggedSecondsOnDate(existingEntries)

    if (
      punchTargetSeconds !== null &&
      loggedSeconds >= Math.max(0, punchTargetSeconds - WORKDAY_QUOTA_TOLERANCE_SECONDS)
    ) {
      await this.storageRepo.save(workspaceId, {
        ...memoryState,
        lastProcessedByDate: {
          ...memoryState.lastProcessedByDate,
          [date]: Math.max(lastProcessedForDate, maxSignalAtMs),
        },
      })

      return Either.success({
        workspaceId,
        date,
        createdCount: 0,
        evaluatedBlocks: 0,
        tasksCount: tasks.length,
        signalsCount: signals.length,
        uniqueIssuesCount: 0,
      })
    }

    const hasManualEntriesOnDate = existingEntries.some(
      (entry) => entry.status !== 'suggestion',
    )
    const timedExistingEntries = filterTimedExistingEntries(existingEntries)
    const blocks = sessionizeTimeline({
      workspaceId,
      date,
      events: signals,
      idleIntervals: timelineResult.success.idleIntervals,
      existingEntries: timedExistingEntries,
      activeTimer: null,
      punchDay,
      config,
      hasManualEntriesOnDate,
    })

    const isNonWorkingDay =
      punchDay !== null &&
      (punchDay.dayStatus === 'off_day' ||
        punchDay.dayStatus === 'holiday' ||
        punchDay.dayStatus === 'leave')
    const hasWorkdayEvidence =
      !isNonWorkingDay && isExpectedWorkday(date, historyEntries)

    if (blocks.length === 0 && !hasWorkdayEvidence) {
      await this.storageRepo.save(workspaceId, {
        ...memoryState,
        lastProcessedByDate: {
          ...memoryState.lastProcessedByDate,
          [date]: Math.max(lastProcessedForDate, maxSignalAtMs),
        },
      })

      return Either.success({
        workspaceId,
        date,
        createdCount: 0,
        evaluatedBlocks: 0,
        tasksCount: tasks.length,
        signalsCount: signals.length,
        uniqueIssuesCount: 0,
      })
    }

    const existingTaskIdsOnDate = new Set<string>()

    for (const entry of existingEntries) {
      if (entry.taskId !== undefined && entry.taskId.length > 0) {
        existingTaskIdsOnDate.add(entry.taskId)
      }
    }

    const knownIssueKeys = new Set<string>(memoryState.dismissedIssueKeys)

    for (const record of memoryState.publishedSuggestions) {
      knownIssueKeys.add(record.issueKey)
    }

    const matcher = new LocalTaskMatcher(tasks, this.semanticScorer)
    const uniqueCandidates = new Map<string, UniqueIssueCandidate>()
    let previousTaskId: string | null = null
    let previousEndedAtMs = 0
    let maxProcessedAtMs = lastProcessedForDate

    for (const block of blocks) {
      if (block.endedAtMs > maxProcessedAtMs) {
        maxProcessedAtMs = block.endedAtMs
      }

      const continuityTaskId =
        previousTaskId !== null &&
        block.startedAtMs - previousEndedAtMs <= MAX_CONTINUITY_GAP_MS
          ? previousTaskId
          : null

      const match = await matcher.matchBlock(
        block,
        memoryState,
        continuityTaskId,
        config,
      )

      if (match === null) {
        continue
      }

      previousTaskId = match.task.taskId
      previousEndedAtMs = block.endedAtMs

      const existingCandidate = uniqueCandidates.get(match.task.taskId)

      if (existingCandidate === undefined) {
        uniqueCandidates.set(match.task.taskId, {
          task: match.task,
          score: match.score,
          reason: match.reason,
          firstSeenIso: block.startedAt,
          contextKeys: block.contextKeys,
        })
        continue
      }

      if (match.score > existingCandidate.score) {
        uniqueCandidates.set(match.task.taskId, {
          task: match.task,
          score: match.score,
          reason: match.reason,
          firstSeenIso: existingCandidate.firstSeenIso,
          contextKeys: existingCandidate.contextKeys,
        })
      }
    }

    if (hasWorkdayEvidence) {
      const habits = detectRecurringHabits(date, historyEntries, tasks)

      for (const habit of habits) {
        if (uniqueCandidates.has(habit.task.taskId)) {
          continue
        }

        uniqueCandidates.set(habit.task.taskId, {
          task: habit.task,
          activityId: habit.activityId,
          score: habit.confidence,
          reason: habit.reason,
          firstSeenIso: `${date}T12:00:00.000Z`,
          contextKeys: [`habit:${habit.reason}`],
        })
      }
    }

    const nextPublished: PublishedSuggestionRecord[] = [
      ...memoryState.publishedSuggestions,
    ]
    let createdCount = 0
    let lastError: string | undefined

    for (const candidate of uniqueCandidates.values()) {
      if (existingTaskIdsOnDate.has(candidate.task.taskId)) {
        continue
      }

      const issueKey = `${workspaceId}:${date}:${candidate.task.taskId}`

      if (knownIssueKeys.has(issueKey)) {
        continue
      }

      const identity = createDeterministicIdentity(issueKey, memoryState.generation)
      const payload: LocalEntryInput = {
        taskId: candidate.task.taskId,
        timeSpentSeconds: 0,
        activityId: candidate.activityId,
        dataSourceId: candidate.task.dataSourceId,
        connectionInstanceId: candidate.task.connectionInstanceId,
        startDate: candidate.firstSeenIso,
        endDate: candidate.firstSeenIso,
        status: 'suggestion',
        source: 'addon',
        addonSource: {
          id: ADDON_ID,
          name: ADDON_NAME,
          metadata: {
            matchReason: candidate.reason,
            matchScore: Number(candidate.score.toFixed(2)),
          },
        },
      }

      const createResult = await this.context.core.timeEntries.createSuggestion(
        workspaceId,
        payload,
        identity,
      )

      if (createResult.isFailure()) {
        lastError = createResult.failure.messageKey
        continue
      }

      existingTaskIdsOnDate.add(candidate.task.taskId)
      knownIssueKeys.add(issueKey)
      createdCount += 1

      nextPublished.push({
        entryId: createResult.success.id,
        commandId: identity.commandId,
        issueKey,
        workspaceId,
        date,
        taskId: candidate.task.taskId,
        contextKeys: candidate.contextKeys,
        createdAt: new Date().toISOString(),
      })
    }

    await this.storageRepo.save(workspaceId, {
      generation: memoryState.generation,
      lastProcessedByDate:
        lastError === undefined
          ? {
              ...memoryState.lastProcessedByDate,
              [date]: maxProcessedAtMs,
            }
          : memoryState.lastProcessedByDate,
      contextWeights: memoryState.contextWeights,
      publishedSuggestions: nextPublished,
      dismissedIssueKeys: memoryState.dismissedIssueKeys,
    })

    return Either.success({
      workspaceId,
      date,
      createdCount,
      evaluatedBlocks: blocks.length,
      tasksCount: tasks.length,
      signalsCount: signals.length,
      uniqueIssuesCount: uniqueCandidates.size,
      lastError,
    })
  }

  private async loadWorkspaceTasks(
    workspaceId: string,
    activeConnections: readonly {
      readonly connectionInstanceId: string
      readonly authorizationRole?: string
    }[],
    explicitTaskIds: readonly string[],
  ): Promise<CoreTask[]> {
    const tasksById = new Map<string, CoreTask>()

    for (const connection of activeConnections) {
      const pageResult = await this.context.core.tasks.list({
        workspaceId,
        connectionInstanceId: connection.connectionInstanceId,
        authorizationRole: connection.authorizationRole,
        limit: TASK_PAGE_LIMIT,
        sortByUpdatedAt: 'desc',
      })

      if (pageResult.isFailure()) {
        continue
      }

      for (const task of pageResult.success.tasks) {
        tasksById.set(task.taskId, task)
      }

      for (const lookupId of explicitTaskIds) {
        if (tasksById.has(lookupId)) {
          continue
        }

        const directResult = await this.context.core.tasks.get({
          workspaceId,
          connectionInstanceId: connection.connectionInstanceId,
          authorizationRole: connection.authorizationRole,
          taskId: lookupId,
        })

        if (directResult.isSuccess()) {
          tasksById.set(directResult.success.taskId, directResult.success)
          continue
        }

        const searchResult = await this.context.core.tasks.search({
          workspaceId,
          connectionInstanceId: connection.connectionInstanceId,
          authorizationRole: connection.authorizationRole,
          search: lookupId,
          limit: 5,
        })

        if (searchResult.isFailure()) {
          continue
        }

        for (const found of searchResult.success.tasks) {
          tasksById.set(found.taskId, found)
        }
      }
    }

    return Array.from(tasksById.values())
  }

  private async loadRecentHistory(
    workspaceId: string,
    targetDate: string,
  ): Promise<TimeEntryRecordDTO[]> {
    const startRange = getLocalDayRangeIso(shiftDateKey(targetDate, -7))
    const endRange = getLocalDayRangeIso(shiftDateKey(targetDate, -1))
    const historyResult = await this.context.core.timeEntries.list(workspaceId, {
      startDate: startRange.startIso,
      endDate: endRange.endIso,
    })

    if (historyResult.isFailure()) {
      return []
    }

    return historyResult.success
  }

  private async loadPunchDay(
    workspaceId: string,
    date: string,
  ): Promise<PunchDayLike | null> {
    const punchResult = await this.context.core.punch.getDay({
      workspaceId,
      date,
    })

    if (punchResult.isFailure()) {
      return null
    }

    return punchResult.success
  }
}
