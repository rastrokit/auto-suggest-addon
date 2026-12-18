import type { CoreTask } from '@rastrokit/sdk'
import MiniSearch from 'minisearch'

import type { ISemanticScorer } from './semantic-scorer'
import type {
  AssociativeMemoryState,
  AutoSuggestConfig,
  MatchReason,
  TaskMatchCandidate,
  WorkSessionBlock,
} from './types'

interface IndexedTaskDocument {
  readonly id: string
  readonly taskId: string
  readonly title: string
  readonly projectName: string
  readonly description: string
}

const EXPLICIT_ID_SCORE = 100
const MEMORY_WEIGHT_MULTIPLIER = 2.0
const SEMANTIC_WEIGHT_MULTIPLIER = 10.0
const MIN_SEMANTIC_SIMILARITY = 0.35
const HIGH_LEXICAL_THRESHOLD = 4.0
const CONTINUITY_BONUS = 1.25
const NOISE_TITLE_PATTERNS = [
  /youtube/i,
  /netflix/i,
  /spotify/i,
  /twitch/i,
  /prime video/i,
  /whatsapp/i,
]

function isPureNoiseText(text: string): boolean {
  const trimmed = text.trim()

  if (trimmed.length === 0) {
    return true
  }

  return NOISE_TITLE_PATTERNS.some((pattern) => pattern.test(trimmed))
}

const STOP_WORDS = new Set([
  'a', 'ao', 'aos', 'as', 'com', 'como', 'da', 'das', 'de', 'do', 'dos',
  'e', 'em', 'na', 'nas', 'no', 'nos', 'o', 'os', 'ou', 'para', 'por',
  'que', 'se', 'sem', 'sob', 'sobre', 'um', 'uma', 'uns', 'umas',
  'and', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or',
  'the', 'to', 'with',
])

function tokenizeMeaningfulTerms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_#-]+/u)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token))
}

export class LocalTaskMatcher {
  private readonly tasksById = new Map<string, CoreTask>()
  private readonly tasksList: CoreTask[] = []
  private readonly searchIndex: MiniSearch<IndexedTaskDocument>
  private readonly semanticScorer: ISemanticScorer

  constructor(tasks: readonly CoreTask[], semanticScorer: ISemanticScorer) {
    this.semanticScorer = semanticScorer
    this.searchIndex = new MiniSearch<IndexedTaskDocument>({
      fields: ['taskId', 'title', 'projectName', 'description'],
      storeFields: ['id'],
      tokenize: tokenizeMeaningfulTerms,
      searchOptions: {
        boost: { taskId: 4, title: 3, projectName: 2, description: 1 },
        fuzzy: 0.2,
        prefix: true,
        tokenize: tokenizeMeaningfulTerms,
      },
    })

    const docs: IndexedTaskDocument[] = []

    for (const task of tasks) {
      if (this.tasksById.has(task.taskId)) {
        continue
      }

      this.tasksById.set(task.taskId, task)
      this.tasksList.push(task)
      docs.push({
        id: task.taskId,
        taskId: task.taskId,
        title: task.title,
        projectName: task.projectName !== undefined ? task.projectName : '',
        description: task.description !== undefined ? task.description : '',
      })
    }

    if (docs.length > 0) {
      this.searchIndex.addAll(docs)
    }
  }

  async matchBlock(
    block: WorkSessionBlock,
    memory: AssociativeMemoryState,
    previousMatchedTaskId: string | null,
    config: AutoSuggestConfig,
  ): Promise<TaskMatchCandidate | null> {
    if (this.tasksById.size === 0) {
      return null
    }

    for (const explicitId of block.explicitTaskIds) {
      const exactTask = this.tasksById.get(explicitId)

      if (exactTask !== undefined) {
        return {
          task: exactTask,
          score: EXPLICIT_ID_SCORE,
          reason: 'explicit_id',
        }
      }
    }

    const candidateScores = new Map<string, { score: number; reason: MatchReason }>()

    const addScore = (taskId: string, delta: number, reason: MatchReason): void => {
      const existing = candidateScores.get(taskId)

      if (existing === undefined) {
        candidateScores.set(taskId, { score: delta, reason })
        return
      }

      const nextScore = existing.score + delta
      const nextReason = delta > existing.score ? reason : existing.reason
      candidateScores.set(taskId, { score: nextScore, reason: nextReason })
    }

    for (const contextKey of block.contextKeys) {
      const taskWeights = memory.contextWeights[contextKey]

      if (taskWeights === undefined) {
        continue
      }

      for (const [taskId, weight] of Object.entries(taskWeights)) {
        if (!this.tasksById.has(taskId) || weight <= 0) {
          continue
        }

        addScore(taskId, weight * MEMORY_WEIGHT_MULTIPLIER, 'learned_memory')
      }
    }

    if (block.combinedText.trim().length > 0) {
      const results = this.searchIndex.search(block.combinedText)

      for (const result of results.slice(0, 10)) {
        const taskId = String(result.id)

        if (!this.tasksById.has(taskId)) {
          continue
        }

        addScore(taskId, result.score, 'bm25_fuzzy')
      }

      let currentTopScore = 0

      for (const entry of candidateScores.values()) {
        if (entry.score > currentTopScore) {
          currentTopScore = entry.score
        }
      }

      if (currentTopScore < HIGH_LEXICAL_THRESHOLD && !isPureNoiseText(block.combinedText)) {
        const semanticResults = await this.semanticScorer.scoreText(
          block.combinedText,
          this.tasksList,
        )

        for (const semantic of semanticResults) {
          if (semantic.similarity < MIN_SEMANTIC_SIMILARITY) {
            continue
          }

          addScore(
            semantic.taskId,
            semantic.similarity * SEMANTIC_WEIGHT_MULTIPLIER,
            'semantic_embedding',
          )
        }
      }
    }

    if (
      previousMatchedTaskId !== null &&
      this.tasksById.has(previousMatchedTaskId) &&
      candidateScores.size > 0 &&
      !isPureNoiseText(block.combinedText)
    ) {
      addScore(previousMatchedTaskId, CONTINUITY_BONUS, 'continuity')
    }

    let bestTaskId: string | null = null
    let bestScore = 0
    let bestReason: MatchReason = 'bm25_fuzzy'
    let hasSemanticOrLexicalSignal = false

    for (const [taskId, entry] of candidateScores.entries()) {
      if (entry.reason !== 'continuity') {
        hasSemanticOrLexicalSignal = true
      }

      if (entry.score > bestScore) {
        bestTaskId = taskId
        bestScore = entry.score
        bestReason = entry.reason
      }
    }

    if (
      !hasSemanticOrLexicalSignal &&
      isPureNoiseText(block.combinedText)
    ) {
      return null
    }

    if (bestTaskId === null || bestScore < config.minConfidenceScore) {
      return null
    }

    const matchedTask = this.tasksById.get(bestTaskId)

    if (matchedTask === undefined) {
      return null
    }

    return {
      task: matchedTask,
      score: bestScore,
      reason: bestReason,
    }
  }
}
