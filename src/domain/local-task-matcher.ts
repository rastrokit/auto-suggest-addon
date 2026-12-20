import type { CoreTask } from '@rastrokit/sdk'
import MiniSearch from 'minisearch'

import { isEntertainmentNoiseText } from './noise-filter'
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
}

interface IndexedDescriptionDocument {
  readonly id: string
  readonly description: string
}

const EXPLICIT_ID_SCORE = 100
const MEMORY_WEIGHT_MULTIPLIER = 2.0
const SEMANTIC_WEIGHT_MULTIPLIER = 10.0
const MIN_SEMANTIC_SIMILARITY = 0.35
const HIGH_LEXICAL_THRESHOLD = 4.0
const CONTINUITY_BONUS = 1.25

const STOP_WORDS = new Set([
  'a', 'ao', 'aos', 'as', 'com', 'como', 'da', 'das', 'de', 'do', 'dos',
  'e', 'em', 'na', 'nas', 'no', 'nos', 'o', 'os', 'ou', 'para', 'por',
  'que', 'se', 'sem', 'sob', 'sobre', 'um', 'uma', 'uns', 'umas',
  'foi', 'ser', 'sao', 'são', 'tem', 'ter', 'nao', 'não', 'sim', 'mas',
  'esta', 'está', 'estao', 'estão', 'era', 'pode', 'podem', 'fazer', 'faz',
  'feito', 'usar', 'usa', 'ver', 'hoje', 'ontem', 'agora', 'antes', 'depois',
  'aqui', 'ali', 'mais', 'menos', 'muito', 'muita', 'muitos', 'muitas',
  'tudo', 'todo', 'toda', 'todos', 'todas', 'cada', 'outro', 'outra',
  'outros', 'outras', 'este', 'esse', 'essa', 'isso', 'isto', 'aquele',
  'aquela', 'meu', 'minha', 'meus', 'minhas', 'seu', 'sua', 'seus', 'suas',
  'nosso', 'nossa', 'nossos', 'nossas', 'hora', 'horas', 'min', 'mins',
  'seg', 'segs', 'chrome', 'google', 'edge', 'firefox', 'opera', 'brave',
  'safari', 'electron', 'browser', 'window', 'untitled', 'localhost',
  'and', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or',
  'the', 'to', 'with', 'that', 'this', 'they', 'them', 'when', 'then',
  'what', 'which', 'where', 'here', 'there', 'not', 'are', 'was', 'were',
  'been', 'have', 'has', 'had', 'will', 'would', 'could', 'should', 'can',
  'may', 'must', 'just', 'more', 'only', 'also', 'some', 'all', 'any',
  'each', 'new',
])

function tokenizeMeaningfulTerms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_#-]+/u)
    .filter(
      (token) =>
        token.length >= 3 &&
        !/^\d+$/.test(token) &&
        !STOP_WORDS.has(token),
    )
}

function countMatchedTerms(
  match: Readonly<Record<string, readonly string[]>>,
): number {
  return Object.keys(match).length
}

function hasTitleOrTaskIdMatch(
  match: Readonly<Record<string, readonly string[]>>,
): boolean {
  for (const fields of Object.values(match)) {
    if (fields.includes('title') || fields.includes('taskId')) {
      return true
    }
  }

  return false
}

const LONG_TITLE_TOKEN_THRESHOLD = 6
const MIN_LONG_TITLE_TERMS = 3
const MIN_LONG_TITLE_COVERAGE = 0.35

const GENERIC_ENGINEERING_TERMS = new Set([
  'api', 'back', 'backend', 'branch', 'build', 'commit', 'config', 'dados',
  'dashboard', 'deploy', 'end', 'erro', 'evento', 'eventos', 'front', 'frontend',
  'local', 'manifest', 'melhoria', 'melhorias', 'merge', 'modulo', 'painel',
  'pedido', 'pipeline', 'pipelines', 'pull', 'release', 'request', 'server',
  'service', 'sistema', 'teste', 'testes', 'ajuste', 'ajustes',
])

function buildUniqueQueryText(text: string): string {
  const uniqueTokens: string[] = []
  const seen = new Set<string>()

  for (const token of tokenizeMeaningfulTerms(text)) {
    if (!seen.has(token)) {
      seen.add(token)
      uniqueTokens.push(token)
    }
  }

  return uniqueTokens.join(' ')
}

function hasStrongTitleEvidence(
  task: CoreTask,
  match: Readonly<Record<string, readonly string[]>>,
): boolean {
  const headerTermsCount = countMatchedTerms(match)

  if (headerTermsCount < 2 || !hasTitleOrTaskIdMatch(match)) {
    return false
  }

  let matchedTitleTermsCount = 0
  let hasNonGenericMatch = false

  for (const [term, fields] of Object.entries(match)) {
    if (!fields.includes('title') && !fields.includes('taskId')) {
      continue
    }

    matchedTitleTermsCount += 1

    if (fields.includes('taskId') || !GENERIC_ENGINEERING_TERMS.has(term)) {
      hasNonGenericMatch = true
    }
  }

  if (!hasNonGenericMatch) {
    return false
  }

  const uniqueTitleTokens = new Set(tokenizeMeaningfulTerms(task.title))

  if (uniqueTitleTokens.size < LONG_TITLE_TOKEN_THRESHOLD) {
    return true
  }

  if (matchedTitleTermsCount >= MIN_LONG_TITLE_TERMS) {
    return true
  }

  return matchedTitleTermsCount / uniqueTitleTokens.size >= MIN_LONG_TITLE_COVERAGE
}

export class LocalTaskMatcher {
  private readonly tasksById = new Map<string, CoreTask>()
  private readonly tasksList: CoreTask[] = []
  private readonly searchIndex: MiniSearch<IndexedTaskDocument>
  private readonly descriptionIndex: MiniSearch<IndexedDescriptionDocument>
  private readonly semanticScorer: ISemanticScorer

  constructor(tasks: readonly CoreTask[], semanticScorer: ISemanticScorer) {
    this.semanticScorer = semanticScorer
    this.searchIndex = new MiniSearch<IndexedTaskDocument>({
      fields: ['taskId', 'title', 'projectName'],
      storeFields: ['id'],
      tokenize: tokenizeMeaningfulTerms,
      searchOptions: {
        boost: { taskId: 4, title: 3, projectName: 1.5 },
        fuzzy: (term) => (term.length >= 5 ? 0.2 : false),
        prefix: (term) => term.length >= 5,
        tokenize: tokenizeMeaningfulTerms,
      },
    })

    this.descriptionIndex = new MiniSearch<IndexedDescriptionDocument>({
      fields: ['description'],
      storeFields: ['id'],
      tokenize: tokenizeMeaningfulTerms,
      searchOptions: {
        boost: { description: 0.5 },
        fuzzy: (term) => (term.length >= 5 ? 0.2 : false),
        prefix: false,
        tokenize: tokenizeMeaningfulTerms,
      },
    })

    const docs: IndexedTaskDocument[] = []
    const descDocs: IndexedDescriptionDocument[] = []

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
      })
      descDocs.push({
        id: task.taskId,
        description: task.description !== undefined ? task.description : '',
      })
    }

    if (docs.length > 0) {
      this.searchIndex.addAll(docs)
      this.descriptionIndex.addAll(descDocs)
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

    if (isEntertainmentNoiseText(block.combinedText)) {
      return null
    }

    const candidateScores = new Map<
      string,
      { task: CoreTask; score: number; reason: MatchReason }
    >()

    const addScore = (task: CoreTask, delta: number, reason: MatchReason): void => {
      const existing = candidateScores.get(task.taskId)

      if (existing === undefined) {
        candidateScores.set(task.taskId, { task, score: delta, reason })
        return
      }

      const nextScore = existing.score + delta
      const nextReason = delta > existing.score ? reason : existing.reason
      candidateScores.set(task.taskId, { task, score: nextScore, reason: nextReason })
    }

    for (const contextKey of block.contextKeys) {
      if (contextKey.startsWith('addon:')) {
        continue
      }

      const taskWeights = memory.contextWeights[contextKey]

      if (taskWeights === undefined) {
        continue
      }

      for (const [taskId, weight] of Object.entries(taskWeights)) {
        const weightedTask = this.tasksById.get(taskId)

        if (weightedTask === undefined || weight <= 0) {
          continue
        }

        addScore(weightedTask, weight * MEMORY_WEIGHT_MULTIPLIER, 'learned_memory')
      }
    }

    const uniqueQueryText = buildUniqueQueryText(block.combinedText)

    if (uniqueQueryText.length > 0) {
      const results = this.searchIndex.search(uniqueQueryText)
      const qualifiedHeaderTasks = new Map<string, CoreTask>()

      for (const result of results.slice(0, 10)) {
        const taskId = String(result.id)
        const matchedHeaderTask = this.tasksById.get(taskId)

        if (
          matchedHeaderTask === undefined ||
          !hasStrongTitleEvidence(matchedHeaderTask, result.match)
        ) {
          continue
        }

        qualifiedHeaderTasks.set(taskId, matchedHeaderTask)
        addScore(matchedHeaderTask, result.score, 'bm25_fuzzy')
      }

      if (qualifiedHeaderTasks.size > 0) {
        const descResults = this.descriptionIndex.search(uniqueQueryText)

        for (const descResult of descResults) {
          const qualifiedTask = qualifiedHeaderTasks.get(String(descResult.id))

          if (qualifiedTask === undefined) {
            continue
          }

          addScore(qualifiedTask, Math.min(descResult.score, 2.0), 'bm25_fuzzy')
        }
      }

      let currentTopScore = 0

      for (const entry of candidateScores.values()) {
        if (entry.score > currentTopScore) {
          currentTopScore = entry.score
        }
      }

      if (currentTopScore < HIGH_LEXICAL_THRESHOLD) {
        const semanticResults = await this.semanticScorer.scoreText(
          block.combinedText,
          this.tasksList,
        )

        for (const semantic of semanticResults) {
          const semanticTask = this.tasksById.get(semantic.taskId)

          if (semanticTask === undefined || semantic.similarity < MIN_SEMANTIC_SIMILARITY) {
            continue
          }

          addScore(
            semanticTask,
            semantic.similarity * SEMANTIC_WEIGHT_MULTIPLIER,
            'semantic_embedding',
          )
        }
      }
    }

    const previousTask =
      previousMatchedTaskId !== null
        ? this.tasksById.get(previousMatchedTaskId)
        : undefined

    if (
      previousTask !== undefined &&
      candidateScores.size > 0 &&
      block.combinedText.trim().length > 0
    ) {
      addScore(previousTask, CONTINUITY_BONUS, 'continuity')
    }

    let bestCandidate: TaskMatchCandidate | null = null

    for (const entry of candidateScores.values()) {
      if (bestCandidate === null || entry.score > bestCandidate.score) {
        bestCandidate = {
          task: entry.task,
          score: entry.score,
          reason: entry.reason,
        }
      }
    }

    if (bestCandidate === null || bestCandidate.score < config.minConfidenceScore) {
      return null
    }

    return bestCandidate
  }
}
