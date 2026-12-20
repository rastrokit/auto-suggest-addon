import type {
  TimeEntryRecordDTO,
  TimerStateDTO,
} from '@rastrokit/sdk'

import { isEntertainmentNoiseText } from './noise-filter'
import type {
  AutoSuggestConfig,
  TimeIntervalMs,
  TimelineSignalEvent,
  WorkSessionBlock,
} from './types'

export interface IdleIntervalLike {
  readonly startedAt: string
  readonly endedAt: string
  readonly durationSeconds: number
}

export interface PunchDayLike {
  readonly dayStatus?: string
  readonly workedSeconds?: number
  readonly expectedWorkSeconds?: number
  readonly reportedWorkedSeconds?: number
  readonly marks: readonly {
    readonly timestamp: string
    readonly kind: string
  }[]
}

const MIN_EXPLICIT_ID_EVIDENCE_SECONDS = 30

export interface SessionizeInput {
  readonly workspaceId: string
  readonly date: string
  readonly events: readonly TimelineSignalEvent[]
  readonly idleIntervals: readonly IdleIntervalLike[]
  readonly existingEntries: readonly TimeEntryRecordDTO[]
  readonly activeTimer: TimerStateDTO | null
  readonly punchDay: PunchDayLike | null
  readonly config: AutoSuggestConfig
  readonly hasManualEntriesOnDate?: boolean
}

function mergeIntervals(intervals: readonly TimeIntervalMs[]): TimeIntervalMs[] {
  const sorted = [...intervals].sort((left, right) => left.startMs - right.startMs)
  const merged: TimeIntervalMs[] = []

  for (const current of sorted) {
    const previous = merged.at(-1)

    if (previous === undefined) {
      merged.push(current)
      continue
    }

    if (current.startMs <= previous.endMs) {
      merged[merged.length - 1] = {
        startMs: previous.startMs,
        endMs: Math.max(previous.endMs, current.endMs),
      }
      continue
    }

    merged.push(current)
  }

  return merged
}

function subtractBlockedIntervals(
  range: TimeIntervalMs,
  blocked: readonly TimeIntervalMs[],
): TimeIntervalMs[] {
  let remaining: TimeIntervalMs[] = [range]

  for (const block of blocked) {
    const nextRemaining: TimeIntervalMs[] = []

    for (const segment of remaining) {
      if (block.endMs <= segment.startMs || block.startMs >= segment.endMs) {
        nextRemaining.push(segment)
        continue
      }

      if (block.startMs > segment.startMs) {
        nextRemaining.push({
          startMs: segment.startMs,
          endMs: block.startMs,
        })
      }

      if (block.endMs < segment.endMs) {
        nextRemaining.push({
          startMs: block.endMs,
          endMs: segment.endMs,
        })
      }
    }

    remaining = nextRemaining
  }

  return remaining
}

function buildBlockedIntervals(input: SessionizeInput): TimeIntervalMs[] {
  const raw: TimeIntervalMs[] = []

  for (const idle of input.idleIntervals) {
    const startMs = Date.parse(idle.startedAt)
    const endMs = Date.parse(idle.endedAt)

    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      raw.push({ startMs, endMs })
    }
  }

  for (const entry of input.existingEntries) {
    if (entry.startDate === undefined || entry.endDate === undefined) {
      continue
    }

    const startMs = Date.parse(entry.startDate)
    const endMs = Date.parse(entry.endDate)

    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      raw.push({ startMs, endMs })
    }
  }

  if (
    input.activeTimer !== null &&
    input.activeTimer.status === 'running' &&
    input.activeTimer.elapsedSeconds > 0
  ) {
    const nowMs = Date.now()
    const timerStartMs = nowMs - input.activeTimer.elapsedSeconds * 1000

    raw.push({
      startMs: timerStartMs,
      endMs: nowMs,
    })
  }

  if (input.punchDay !== null) {
    let breakStartMs: number | null = null

    for (const mark of input.punchDay.marks) {
      const markMs = Date.parse(mark.timestamp)

      if (Number.isNaN(markMs)) {
        continue
      }

      if (mark.kind === 'break_start') {
        breakStartMs = markMs
        continue
      }

      if (mark.kind === 'break_end' && breakStartMs !== null && markMs > breakStartMs) {
        raw.push({ startMs: breakStartMs, endMs: markMs })
        breakStartMs = null
      }
    }
  }

  return mergeIntervals(raw)
}

function hasConflictingExplicitIds(
  leftIds: readonly string[],
  rightIds: readonly string[],
): boolean {
  if (leftIds.length === 0 || rightIds.length === 0) {
    return false
  }

  for (const id of leftIds) {
    if (rightIds.includes(id)) {
      return false
    }
  }

  return true
}

function buildWorkBlock(
  workspaceId: string,
  date: string,
  events: readonly TimelineSignalEvent[],
  segment: TimeIntervalMs,
): WorkSessionBlock {
  const explicitDurationById = new Map<string, number>()
  const contextKeys: string[] = []

  for (const event of events) {
    for (const taskId of event.explicitTaskIds) {
      const prev = explicitDurationById.get(taskId)
      const base = prev !== undefined ? prev : 0
      explicitDurationById.set(taskId, base + event.durationSeconds)
    }

    for (const key of event.contextKeys) {
      if (!contextKeys.includes(key)) {
        contextKeys.push(key)
      }
    }
  }

  const explicitTaskIds: string[] = []

  for (const [taskId, duration] of explicitDurationById.entries()) {
    if (duration >= MIN_EXPLICIT_ID_EVIDENCE_SECONDS) {
      explicitTaskIds.push(taskId)
    }
  }

  const textParts: string[] = []

  for (const event of events) {
    const isNoiseEvent =
      event.explicitTaskIds.length === 0 && isEntertainmentNoiseText(event.searchText)

    if (isNoiseEvent || event.searchText.length === 0) {
      continue
    }

    if (event.explicitTaskIds.length > 0) {
      const hasSustainedId = event.explicitTaskIds.some((id) => explicitTaskIds.includes(id))

      if (!hasSustainedId) {
        continue
      }
    }

    textParts.push(event.searchText)
  }

  const startedAt = new Date(segment.startMs).toISOString()
  const endedAt = new Date(segment.endMs).toISOString()
  const durationSeconds = Math.max(1, Math.round((segment.endMs - segment.startMs) / 1000))
  const blockKey = `${workspaceId}:${date}:${segment.startMs}`

  return {
    blockKey,
    startedAtMs: segment.startMs,
    endedAtMs: segment.endMs,
    startedAt,
    endedAt,
    durationSeconds,
    events,
    explicitTaskIds,
    contextKeys,
    combinedText: textParts.join(' '),
  }
}

function isWeekendDateKey(dateKey: string): boolean {
  const parsed = new Date(`${dateKey}T12:00:00.000Z`)
  const weekday = parsed.getUTCDay()

  return weekday === 0 || weekday === 6
}

function hasWorkedPunchMarks(punchDay: PunchDayLike | null): boolean {
  if (punchDay === null) {
    return false
  }

  return punchDay.marks.length > 0
}

function hasLateNightPunchCoverage(
  block: WorkSessionBlock,
  punchDay: PunchDayLike | null,
): boolean {
  if (punchDay === null) {
    return false
  }

  for (const mark of punchDay.marks) {
    const markMs = Date.parse(mark.timestamp)

    if (Number.isNaN(markMs) || markMs > block.endedAtMs) {
      continue
    }

    const markHour = new Date(markMs).getHours()

    if (markHour >= 0 && markHour < 6) {
      return true
    }
  }

  return false
}

function isLateNightUnanchored(
  block: WorkSessionBlock,
  punchDay: PunchDayLike | null,
): boolean {
  if (block.explicitTaskIds.length > 0) {
    return false
  }

  const startHour = new Date(block.startedAtMs).getHours()
  const endHour = new Date(block.endedAtMs).getHours()

  if (!(startHour >= 0 && startHour < 6 && endHour >= 0 && endHour < 6)) {
    return false
  }

  return !hasLateNightPunchCoverage(block, punchDay)
}

function isUnworkedWeekendUnanchored(
  block: WorkSessionBlock,
  date: string,
  punchDay: PunchDayLike | null,
  existingEntries: readonly TimeEntryRecordDTO[],
  hasManualEntriesOnDate?: boolean,
): boolean {
  if (!isWeekendDateKey(date)) {
    return false
  }

  if (block.explicitTaskIds.length > 0) {
    return false
  }

  if (hasWorkedPunchMarks(punchDay)) {
    return false
  }

  if (hasManualEntriesOnDate === true) {
    return false
  }

  return !existingEntries.some((entry) => entry.status !== 'suggestion')
}

export function sessionizeTimeline(input: SessionizeInput): WorkSessionBlock[] {
  if (input.events.length === 0) {
    return []
  }

  if (
    input.punchDay !== null &&
    (input.punchDay.dayStatus === 'off_day' ||
      input.punchDay.dayStatus === 'holiday' ||
      input.punchDay.dayStatus === 'leave')
  ) {
    return []
  }

  const sortedEvents = [...input.events].sort(
    (left, right) => left.startedAtMs - right.startedAtMs,
  )
  const blockedIntervals = buildBlockedIntervals(input)
  const maxGapMs = input.config.maxGapSeconds * 1000
  const blocks: WorkSessionBlock[] = []

  let currentGroup: TimelineSignalEvent[] = []
  let groupStartMs = 0
  let groupEndMs = 0
  let groupExplicitIds: string[] = []

  const flushGroup = (): void => {
    const freeSegments = subtractBlockedIntervals(
      { startMs: groupStartMs, endMs: groupEndMs },
      blockedIntervals,
    )

    for (const segment of freeSegments) {
      const durationSeconds = Math.round((segment.endMs - segment.startMs) / 1000)

      if (durationSeconds < input.config.minBlockSeconds) {
        continue
      }

      const segmentEvents = currentGroup.filter(
        (event) => event.endedAtMs >= segment.startMs && event.startedAtMs <= segment.endMs,
      )

      if (segmentEvents.length === 0) {
        continue
      }

      const block = buildWorkBlock(
        input.workspaceId,
        input.date,
        segmentEvents,
        segment,
      )

      if (
        !isLateNightUnanchored(block, input.punchDay) &&
        !isUnworkedWeekendUnanchored(
          block,
          input.date,
          input.punchDay,
          input.existingEntries,
          input.hasManualEntriesOnDate,
        )
      ) {
        blocks.push(block)
      }
    }

    currentGroup = []
    groupStartMs = 0
    groupEndMs = 0
    groupExplicitIds = []
  }

  for (const event of sortedEvents) {
    if (currentGroup.length === 0) {
      currentGroup.push(event)
      groupStartMs = event.startedAtMs
      groupEndMs = event.endedAtMs
      groupExplicitIds = [...event.explicitTaskIds]
      continue
    }

    const gapMs = event.startedAtMs - groupEndMs
    const exceedsGap = gapMs > maxGapMs
    const explicitConflict = hasConflictingExplicitIds(
      groupExplicitIds,
      event.explicitTaskIds,
    )

    if (exceedsGap || explicitConflict) {
      flushGroup()
      currentGroup.push(event)
      groupStartMs = event.startedAtMs
      groupEndMs = event.endedAtMs
      groupExplicitIds = [...event.explicitTaskIds]
      continue
    }

    currentGroup.push(event)
    groupEndMs = Math.max(groupEndMs, event.endedAtMs)

    for (const taskId of event.explicitTaskIds) {
      if (!groupExplicitIds.includes(taskId)) {
        groupExplicitIds.push(taskId)
      }
    }
  }

  flushGroup()

  return blocks
}
