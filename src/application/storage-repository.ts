import {
  type AddonVaultScope,
  type AppError,
  Either,
  type IAddonStorageAPI,
} from '@rastrokit/sdk'

import {
  type AssociativeMemoryState,
  createEmptyMemoryState,
  type PublishedSuggestionRecord,
} from '../domain/types'

const MEMORY_STORAGE_KEY = 'auto-suggest:v1:memory'

function isPlainRecord(
  value: object | string | number | boolean | null | undefined,
): value is Record<string, object | string | number | boolean | null | undefined> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseLastProcessedByDate(
  raw: object | string | number | boolean | null | undefined,
): Record<string, number> {
  if (!isPlainRecord(raw)) {
    return {}
  }

  const result: Record<string, number> = {}

  for (const [dateKey, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      result[dateKey] = value
    }
  }

  return result
}

function parseContextWeights(
  raw: object | string | number | boolean | null | undefined,
): Record<string, Record<string, number>> {
  if (!isPlainRecord(raw)) {
    return {}
  }

  const result: Record<string, Record<string, number>> = {}

  for (const [contextKey, taskMapRaw] of Object.entries(raw)) {
    if (!isPlainRecord(taskMapRaw)) {
      continue
    }

    const taskWeights: Record<string, number> = {}

    for (const [taskId, weightRaw] of Object.entries(taskMapRaw)) {
      if (typeof weightRaw === 'number' && Number.isFinite(weightRaw)) {
        taskWeights[taskId] = weightRaw
      }
    }

    result[contextKey] = taskWeights
  }

  return result
}

function parsePublishedSuggestions(
  raw: object | string | number | boolean | null | undefined,
): PublishedSuggestionRecord[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const records: PublishedSuggestionRecord[] = []

  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }

    const entryId = item.entryId
    const commandId = item.commandId
    const issueKey = item.issueKey
    const workspaceId = item.workspaceId
    const date = item.date
    const taskId = item.taskId
    const createdAt = item.createdAt
    const contextKeysRaw = item.contextKeys

    if (
      typeof entryId !== 'string' ||
      typeof commandId !== 'string' ||
      typeof issueKey !== 'string' ||
      typeof workspaceId !== 'string' ||
      typeof date !== 'string' ||
      typeof taskId !== 'string' ||
      typeof createdAt !== 'string' ||
      !Array.isArray(contextKeysRaw)
    ) {
      continue
    }

    const contextKeys: string[] = []

    for (const key of contextKeysRaw) {
      if (typeof key === 'string') {
        contextKeys.push(key)
      }
    }

    records.push({
      entryId,
      commandId,
      issueKey,
      workspaceId,
      date,
      taskId,
      contextKeys,
      createdAt,
    })
  }

  return records
}

function parseDismissedKeys(
  raw: object | string | number | boolean | null | undefined,
): string[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const keys: string[] = []

  for (const item of raw) {
    if (typeof item === 'string') {
      keys.push(item)
    }
  }

  return keys
}

function parseMemoryJson(serialized: string): AssociativeMemoryState {
  const trimmed = serialized.trim()

  if (!trimmed.startsWith('{')) {
    return createEmptyMemoryState()
  }

  const parsed: object | string | number | boolean | null = JSON.parse(trimmed)

  if (!isPlainRecord(parsed)) {
    return createEmptyMemoryState()
  }

  const generation =
    typeof parsed.generation === 'number' && Number.isFinite(parsed.generation)
      ? parsed.generation
      : 0

  return {
    generation,
    lastProcessedByDate: parseLastProcessedByDate(parsed.lastProcessedByDate),
    contextWeights: parseContextWeights(parsed.contextWeights),
    publishedSuggestions: parsePublishedSuggestions(parsed.publishedSuggestions),
    dismissedIssueKeys: parseDismissedKeys(parsed.dismissedIssueKeys),
  }
}

export class MemoryStorageRepository {
  private readonly storage: IAddonStorageAPI

  constructor(storage: IAddonStorageAPI) {
    this.storage = storage
  }

  async load(
    workspaceId: string,
  ): Promise<Either<AppError, AssociativeMemoryState>> {
    const scope: AddonVaultScope = { kind: 'workspace', workspaceId }
    const result = await this.storage.get(scope, MEMORY_STORAGE_KEY)

    if (result.isFailure()) {
      return result.forwardFailure()
    }

    if (result.success === null) {
      return Either.success(createEmptyMemoryState())
    }

    return Either.success(parseMemoryJson(result.success))
  }

  async save(
    workspaceId: string,
    state: AssociativeMemoryState,
  ): Promise<Either<AppError, void>> {
    const scope: AddonVaultScope = { kind: 'workspace', workspaceId }
    const serialized = JSON.stringify(state)

    return this.storage.set(scope, MEMORY_STORAGE_KEY, serialized)
  }

  async clearDismissed(workspaceId: string): Promise<Either<AppError, void>> {
    const currentResult = await this.load(workspaceId)

    if (currentResult.isFailure()) {
      return currentResult.forwardFailure()
    }

    const nextGeneration = (currentResult.success.generation ?? 0) + 1

    return this.save(workspaceId, {
      ...currentResult.success,
      generation: nextGeneration,
      lastProcessedByDate: {},
      publishedSuggestions: [],
      dismissedIssueKeys: [],
    })
  }
}
