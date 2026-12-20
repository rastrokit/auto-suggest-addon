import type { TimeEntryRecordDTO } from '@rastrokit/sdk'

import type {
  AssociativeMemoryState,
  PublishedSuggestionRecord,
} from '../domain/types'

const ACCEPT_REINFORCEMENT = 1.0
const DISMISS_DECAY = 0.5
const MAX_CONTEXT_WEIGHT = 10.0
const MAX_DISMISSED_HISTORY = 500

function adjustWeight(
  weights: Record<string, Record<string, number>>,
  contextKeys: readonly string[],
  taskId: string,
  delta: number,
): void {
  for (const contextKey of contextKeys) {
    let taskMap = weights[contextKey]

    if (taskMap === undefined) {
      if (delta <= 0) {
        continue
      }

      taskMap = {}
      weights[contextKey] = taskMap
    }

    const current = taskMap[taskId]
    const baseWeight = current !== undefined ? current : 0
    const nextWeight = Math.min(MAX_CONTEXT_WEIGHT, Math.max(0, baseWeight + delta))

    if (nextWeight === 0) {
      delete taskMap[taskId]
      continue
    }

    taskMap[taskId] = nextWeight
  }
}

export function reconcileFeedback(
  state: AssociativeMemoryState,
  existingEntries: readonly TimeEntryRecordDTO[],
  targetDate: string,
): AssociativeMemoryState {
  if (state.publishedSuggestions.length === 0) {
    return state
  }

  const entriesById = new Map<string, TimeEntryRecordDTO>()

  for (const entry of existingEntries) {
    entriesById.set(entry.id, entry)
  }

  const nextWeights: Record<string, Record<string, number>> = {}

  for (const [contextKey, taskMap] of Object.entries(state.contextWeights)) {
    nextWeights[contextKey] = { ...taskMap }
  }

  const remainingSuggestions: PublishedSuggestionRecord[] = []
  const nextDismissed = [...state.dismissedIssueKeys]

  for (const record of state.publishedSuggestions) {
    if (record.date !== targetDate) {
      remainingSuggestions.push(record)
      continue
    }

    const entry = entriesById.get(record.entryId)

    if (entry === undefined) {
      if (!nextDismissed.includes(record.issueKey)) {
        nextDismissed.push(record.issueKey)
      }

      adjustWeight(nextWeights, record.contextKeys, record.taskId, -DISMISS_DECAY)
      continue
    }

    if (entry.status === 'suggestion') {
      remainingSuggestions.push(record)
      continue
    }

    const acceptedTaskId =
      entry.taskId !== undefined && entry.taskId.length > 0
        ? entry.taskId
        : record.taskId

    adjustWeight(nextWeights, record.contextKeys, acceptedTaskId, ACCEPT_REINFORCEMENT)

    if (acceptedTaskId !== record.taskId) {
      adjustWeight(nextWeights, record.contextKeys, record.taskId, -DISMISS_DECAY)
    }
  }

  const trimmedDismissed =
    nextDismissed.length > MAX_DISMISSED_HISTORY
      ? nextDismissed.slice(nextDismissed.length - MAX_DISMISSED_HISTORY)
      : nextDismissed

  return {
    generation: state.generation,
    lastProcessedByDate: state.lastProcessedByDate,
    contextWeights: nextWeights,
    publishedSuggestions: remainingSuggestions,
    dismissedIssueKeys: trimmedDismissed,
  }
}
