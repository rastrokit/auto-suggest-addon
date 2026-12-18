import type { CoreTask } from '@rastrokit/sdk'

export type MatchingMode = 'fast' | 'semantic'

export interface AutoSuggestConfig {
  readonly enabled: boolean
  readonly minBlockSeconds: number
  readonly maxGapSeconds: number
  readonly minConfidenceScore: number
  readonly lookbackDays: number
  readonly matchingMode: MatchingMode
}

export const DEFAULT_AUTO_SUGGEST_CONFIG: AutoSuggestConfig = {
  enabled: true,
  minBlockSeconds: 180,
  maxGapSeconds: 900,
  minConfidenceScore: 3.5,
  lookbackDays: 1,
  matchingMode: 'fast',
}

export interface TimelineSignalEvent {
  readonly itemId: string
  readonly addonId: string
  readonly addonName: string
  readonly title: string
  readonly subtitle: string
  readonly groupId: string
  readonly groupLabel: string
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly durationSeconds: number
  readonly explicitTaskIds: readonly string[]
  readonly contextKeys: readonly string[]
  readonly searchText: string
}

export interface TimeIntervalMs {
  readonly startMs: number
  readonly endMs: number
}

export interface WorkSessionBlock {
  readonly blockKey: string
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly startedAt: string
  readonly endedAt: string
  readonly durationSeconds: number
  readonly events: readonly TimelineSignalEvent[]
  readonly explicitTaskIds: readonly string[]
  readonly contextKeys: readonly string[]
  readonly combinedText: string
}

export type MatchReason =
  | 'explicit_id'
  | 'learned_memory'
  | 'bm25_fuzzy'
  | 'semantic_embedding'
  | 'continuity'
  | 'daily_habit'
  | 'weekly_habit'

export interface TaskMatchCandidate {
  readonly task: CoreTask
  readonly score: number
  readonly reason: MatchReason
}

export interface PublishedSuggestionRecord {
  readonly entryId: string
  readonly commandId: string
  readonly issueKey: string
  readonly workspaceId: string
  readonly date: string
  readonly taskId: string
  readonly contextKeys: readonly string[]
  readonly createdAt: string
}

export interface AssociativeMemoryState {
  readonly generation?: number
  readonly lastProcessedByDate: Record<string, number>
  readonly contextWeights: Record<string, Record<string, number>>
  readonly publishedSuggestions: PublishedSuggestionRecord[]
  readonly dismissedIssueKeys: string[]
}

export function createEmptyMemoryState(): AssociativeMemoryState {
  return {
    generation: 0,
    lastProcessedByDate: {},
    contextWeights: {},
    publishedSuggestions: [],
    dismissedIssueKeys: [],
  }
}
