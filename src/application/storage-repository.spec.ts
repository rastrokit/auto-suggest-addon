import { AppError, Either, type IAddonStorageAPI } from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { createEmptyMemoryState } from '../domain/types'
import { MemoryStorageRepository } from './storage-repository'

function createStorageMock(
  initial: string | null = null,
): { storage: IAddonStorageAPI; map: Map<string, string> } {
  const map = new Map<string, string>()

  if (initial !== null) {
    map.set('ws-1:auto-suggest:v1:memory', initial)
  }

  const storage = {
    get: async (scope: { workspaceId?: string }, key: string) => {
      const k = `${scope.workspaceId ?? 'global'}:${key}`
      const value = map.get(k)

      return Either.success(value !== undefined ? value : null)
    },
    set: async (scope: { workspaceId?: string }, key: string, value: string) => {
      const k = `${scope.workspaceId ?? 'global'}:${key}`
      map.set(k, value)

      return Either.success()
    },
  } as unknown as IAddonStorageAPI

  return { storage, map }
}

describe('MemoryStorageRepository', () => {
  it('propagates storage failures on load and clearDismissed', async () => {
    const failingStorage = {
      get: async () => Either.failure(AppError.Internal('STORAGE_READ_ERROR')),
      set: async () => Either.success(),
    } as unknown as IAddonStorageAPI

    const repo = new MemoryStorageRepository(failingStorage)
    const loadResult = await repo.load('ws-1')
    const clearResult = await repo.clearDismissed('ws-1')

    expect(loadResult.isFailure()).toBe(true)
    expect(clearResult.isFailure()).toBe(true)
  })

  it('returns empty state when serialized value is non-object JSON or non-json prefix', async () => {
    const nonJson = createStorageMock('corrupted-plain-text')
    const arrayJson = createStorageMock('[1,2,3]')
    const nonObjectRepo = new MemoryStorageRepository(arrayJson.storage)
    const nonJsonRepo = new MemoryStorageRepository(nonJson.storage)

    const r1 = await nonJsonRepo.load('ws-1')
    const r2 = await nonObjectRepo.load('ws-1')

    expect(r1.isSuccess() && r1.success).toEqual(createEmptyMemoryState())
    expect(r2.isSuccess() && r2.success).toEqual(createEmptyMemoryState())
  })

  it('sanitizes malformed nested fields when loading stored state', async () => {
    const malformed = JSON.stringify({
      generation: 'bad',
      lastProcessedByDate: 'bad',
      contextWeights: 'bad',
      publishedSuggestions: 'bad',
      dismissedIssueKeys: 'bad',
    })
    const { storage } = createStorageMock(malformed)
    const repo = new MemoryStorageRepository(storage)
    const res = await repo.load('ws-1')

    expect(res.isSuccess() && res.success).toEqual(createEmptyMemoryState())

    const partiallyMalformed = JSON.stringify({
      generation: 2,
      lastProcessedByDate: { '2026-12-17': 1000, badDate: 'nan' },
      contextWeights: {
        invalidMap: 'skip',
        'repo:rastro': { '101': 2, '102': 'nan' },
      },
      publishedSuggestions: [
        null,
        { entryId: 123 },
        {
          entryId: 'e1',
          commandId: 'c1',
          issueKey: 'ws-1:2026-12-17:101',
          workspaceId: 'ws-1',
          date: '2026-12-17',
          taskId: '101',
          createdAt: '2026-12-17T00:00:00.000Z',
          contextKeys: ['repo:rastro', 42],
        },
      ],
      dismissedIssueKeys: ['k1', 99],
    })
    const partialRepo = new MemoryStorageRepository(
      createStorageMock(partiallyMalformed).storage,
    )
    const partialRes = await partialRepo.load('ws-1')

    expect(partialRes.isSuccess()).toBe(true)

    if (partialRes.isSuccess()) {
      expect(partialRes.success.generation).toBe(2)
      expect(partialRes.success.lastProcessedByDate).toEqual({ '2026-12-17': 1000 })
      expect(partialRes.success.contextWeights).toEqual({ 'repo:rastro': { '101': 2 } })
      expect(partialRes.success.publishedSuggestions).toHaveLength(1)
      expect(partialRes.success.publishedSuggestions[0].contextKeys).toEqual(['repo:rastro'])
      expect(partialRes.success.dismissedIssueKeys).toEqual(['k1'])
    }
  })

  it('increments generation and clears suggestions/dismissed keys while preserving contextWeights', async () => {
    const initial = JSON.stringify({
      generation: 1,
      lastProcessedByDate: { '2026-12-17': 999 },
      contextWeights: { 'repo:rastro': { '101': 3 } },
      publishedSuggestions: [],
      dismissedIssueKeys: ['ws-1:2026-12-17:101'],
    })
    const { storage } = createStorageMock(initial)
    const repo = new MemoryStorageRepository(storage)

    const cleared = await repo.clearDismissed('ws-1')
    expect(cleared.isSuccess()).toBe(true)

    const reloaded = await repo.load('ws-1')
    expect(reloaded.isSuccess()).toBe(true)

    if (reloaded.isSuccess()) {
      expect(reloaded.success.generation).toBe(2)
      expect(reloaded.success.lastProcessedByDate).toEqual({})
      expect(reloaded.success.dismissedIssueKeys).toEqual([])
      expect(reloaded.success.contextWeights).toEqual({ 'repo:rastro': { '101': 3 } })
    }
  })
})
