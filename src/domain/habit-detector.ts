import type { CoreTask, TimeEntryRecordDTO } from '@rastrokit/sdk'

export type HabitReason = 'daily_habit' | 'weekly_habit'

export interface HabitCandidate {
  readonly task: CoreTask
  readonly activityId?: string
  readonly reason: HabitReason
  readonly confidence: number
}

const MIN_ACTIVE_DAYS_FOR_DAILY = 3
const DAILY_FREQUENCY_THRESHOLD = 0.6
const MIN_SAME_WEEKDAY_OCCURRENCES = 2
const WEEKLY_FREQUENCY_THRESHOLD = 0.75

export function isExpectedWorkday(
  targetDate: string,
  historyEntries: readonly TimeEntryRecordDTO[],
): boolean {
  const targetWeekday = getWeekdayFromDateKey(targetDate)

  for (const entry of historyEntries) {
    if (entry.status === 'suggestion') {
      continue
    }

    const dateKey = extractEntryDateKey(entry)

    if (dateKey !== null && getWeekdayFromDateKey(dateKey) === targetWeekday) {
      return true
    }
  }

  return targetWeekday >= 1 && targetWeekday <= 5
}

function extractEntryDateKey(entry: TimeEntryRecordDTO): string | null {
  const sourceDate =
    entry.startDate !== undefined && entry.startDate.length >= 10
      ? entry.startDate
      : entry.createdAt

  if (sourceDate === undefined || sourceDate.length < 10) {
    return null
  }

  return sourceDate.slice(0, 10)
}

function getWeekdayFromDateKey(dateKey: string): number {
  const parsed = new Date(`${dateKey}T12:00:00.000Z`)

  return parsed.getUTCDay()
}

function pickMostFrequentActivity(
  counts: ReadonlyMap<string, number>,
): string | undefined {
  let bestId: string | undefined
  let bestCount = 0

  for (const [activityId, count] of counts.entries()) {
    if (count > bestCount) {
      bestId = activityId
      bestCount = count
    }
  }

  return bestId
}

export function extractFrequentHistoryTaskIds(
  historyEntries: readonly TimeEntryRecordDTO[],
  targetDate: string,
): string[] {
  const daysByTask = new Map<string, Set<string>>()

  for (const entry of historyEntries) {
    if (entry.status === 'suggestion') {
      continue
    }

    if (entry.taskId === undefined || entry.taskId.length === 0) {
      continue
    }

    const dateKey = extractEntryDateKey(entry)

    if (dateKey === null || dateKey >= targetDate) {
      continue
    }

    let dates = daysByTask.get(entry.taskId)

    if (dates === undefined) {
      dates = new Set<string>()
      daysByTask.set(entry.taskId, dates)
    }

    dates.add(dateKey)
  }

  const frequentIds: string[] = []

  for (const [taskId, dates] of daysByTask.entries()) {
    if (dates.size >= 2) {
      frequentIds.push(taskId)
    }
  }

  return frequentIds
}

export function detectRecurringHabits(
  targetDate: string,
  historyEntries: readonly TimeEntryRecordDTO[],
  tasks: readonly CoreTask[],
): HabitCandidate[] {
  if (historyEntries.length === 0 || tasks.length === 0) {
    return []
  }

  const tasksById = new Map<string, CoreTask>()

  for (const task of tasks) {
    tasksById.set(task.taskId, task)
  }

  const activeDays = new Set<string>()
  const sameWeekdayActiveDays = new Set<string>()
  const daysByTask = new Map<string, Set<string>>()
  const sameWeekdayDaysByTask = new Map<string, Set<string>>()
  const activityCountsByTask = new Map<string, Map<string, number>>()
  const targetWeekday = getWeekdayFromDateKey(targetDate)

  for (const entry of historyEntries) {
    if (entry.status === 'suggestion') {
      continue
    }

    const dateKey = extractEntryDateKey(entry)

    if (dateKey === null || dateKey >= targetDate) {
      continue
    }

    activeDays.add(dateKey)
    const entryWeekday = getWeekdayFromDateKey(dateKey)

    if (entryWeekday === targetWeekday) {
      sameWeekdayActiveDays.add(dateKey)
    }

    if (entry.taskId === undefined || entry.taskId.length === 0) {
      continue
    }

    let taskDays = daysByTask.get(entry.taskId)

    if (taskDays === undefined) {
      taskDays = new Set<string>()
      daysByTask.set(entry.taskId, taskDays)
    }

    taskDays.add(dateKey)

    if (entryWeekday === targetWeekday) {
      let weekdayDays = sameWeekdayDaysByTask.get(entry.taskId)

      if (weekdayDays === undefined) {
        weekdayDays = new Set<string>()
        sameWeekdayDaysByTask.set(entry.taskId, weekdayDays)
      }

      weekdayDays.add(dateKey)
    }

    if (entry.activityId !== undefined && entry.activityId.length > 0) {
      let activityMap = activityCountsByTask.get(entry.taskId)

      if (activityMap === undefined) {
        activityMap = new Map<string, number>()
        activityCountsByTask.set(entry.taskId, activityMap)
      }

      const prevCount = activityMap.get(entry.activityId)
      activityMap.set(entry.activityId, (prevCount !== undefined ? prevCount : 0) + 1)
    }
  }

  const totalActiveDays = activeDays.size

  if (totalActiveDays < MIN_ACTIVE_DAYS_FOR_DAILY) {
    return []
  }

  const candidates: HabitCandidate[] = []

  for (const [taskId, taskDays] of daysByTask.entries()) {
    const task = tasksById.get(taskId)

    if (task === undefined) {
      continue
    }

    const dailyRatio = taskDays.size / totalActiveDays
    const weekdayDays = sameWeekdayDaysByTask.get(taskId)
    const weekdayHits = weekdayDays !== undefined ? weekdayDays.size : 0
    const weekdayRatio =
      sameWeekdayActiveDays.size >= MIN_SAME_WEEKDAY_OCCURRENCES
        ? weekdayHits / sameWeekdayActiveDays.size
        : 0

    const activityCounts = activityCountsByTask.get(taskId)
    const activityId =
      activityCounts !== undefined
        ? pickMostFrequentActivity(activityCounts)
        : undefined

    if (dailyRatio >= DAILY_FREQUENCY_THRESHOLD) {
      candidates.push({
        task,
        activityId,
        reason: 'daily_habit',
        confidence: Number(dailyRatio.toFixed(2)),
      })
      continue
    }

    if (
      sameWeekdayActiveDays.size >= MIN_SAME_WEEKDAY_OCCURRENCES &&
      weekdayRatio >= WEEKLY_FREQUENCY_THRESHOLD
    ) {
      candidates.push({
        task,
        activityId,
        reason: 'weekly_habit',
        confidence: Number(weekdayRatio.toFixed(2)),
      })
    }
  }

  candidates.sort((left, right) => right.confidence - left.confidence)

  return candidates
}
