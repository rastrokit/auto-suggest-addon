import type {
  TimeEntryRecordDTO,
  TimerStateDTO,
} from '@rastrokit/sdk'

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
  readonly marks: readonly {
    readonly timestamp: string
    readonly kind: string
  }[]
}

export interface SessionizeInput {
  readonly workspaceId: string
  readonly date: string
  readonly events: readonly TimelineSignalEvent[]
  readonly idleIntervals: readonly IdleIntervalLike[]
  readonly existingEntries: readonly TimeEntryRecordDTO[]
  readonly activeTimer: TimerStateDTO | null
  readonly punchDay: PunchDayLike | null
  readonly config: AutoSuggestConfig
}

function mergeIntervals(intervals: readonly TimeIntervalMs[]): TimeIntervalMs[] {
  if (intervals.length === 0) {
    return []
  }

  const sorted = [...intervals].sort((left, right) => left.startMs - right.startMs)
  const merged: TimeIntervalMs[] = []

  for (const current of sorted) {
    if (current.endMs <= current.startMs) {
      continue
    }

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
  const explicitTaskIds: string[] = []
  const contextKeys: string[] = []
  const textParts: string[] = []

  for (const event of events) {
    for (const taskId of event.explicitTaskIds) {
      if (!explicitTaskIds.includes(taskId)) {
        explicitTaskIds.push(taskId)
      }
    }

    for (const key of event.contextKeys) {
      if (!contextKeys.includes(key)) {
        contextKeys.push(key)
      }
    }

    if (event.searchText.length > 0) {
      textParts.push(event.searchText)
    }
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
    if (currentGroup.length === 0) {
      return
    }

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

      blocks.push(
        buildWorkBlock(input.workspaceId, input.date, segmentEvents, segment),
      )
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
