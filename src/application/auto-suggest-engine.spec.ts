import {
  type AddonContext,
  type CoreConnection,
  type CoreTask,
  Either,
  type LocalEntryInput,
  type LocalOperationIdentity,
  type TimeEntryRecordDTO,
} from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { NullSemanticScorer } from '../domain/semantic-scorer'
import { DEFAULT_AUTO_SUGGEST_CONFIG } from '../domain/types'
import { IssueTrackerEngine } from './auto-suggest-engine'
import { MemoryStorageRepository } from './storage-repository'

describe('IssueTrackerEngine', () => {
  it('creates one unique 0h suggestion per issue per day without comments or duplicates', async () => {
    const storageMap = new Map<string, string>()
    const createdSuggestions: Array<{
      payload: LocalEntryInput
      operation: LocalOperationIdentity
    }> = []

    const task: CoreTask = {
      workspaceId: 'ws-1',
      connectionInstanceId: 'conn-1',
      dataSourceId: 'redmine',
      taskId: '81249',
      title: 'Implementar cache local',
      status: { id: '1', name: 'In Progress' },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z',
    }

    const connection: CoreConnection = {
      workspaceId: 'ws-1',
      connectionInstanceId: 'conn-1',
      addonId: 'redmine',
      connectionProfileId: 'redmine',
      cardinality: 'multi',
      status: 'connected',
      identity: null,
      capabilities: ['dataSource'],
    }

    const context = {
      core: {
        connections: {
          list: async () => Either.success([connection]),
        },
        tasks: {
          list: async () => Either.success({ tasks: [task], hasMore: false }),
          get: async () => Either.success(task),
          search: async () => Either.success({ tasks: [], hasMore: false }),
        },
        observer: {
          getTimeline: async () =>
            Either.success({
              date: '2026-12-17',
              idleIntervals: [],
              tracks: [
                {
                  addonId: 'git-watcher',
                  addonName: 'Git Watcher',
                  totalSeconds: 3600,
                  items: [
                    {
                      itemId: 'item-1',
                      title: 'Commit feat/cache #81249',
                      startedAt: '2026-12-17T09:00:00.000Z',
                      endedAt: '2026-12-17T09:30:00.000Z',
                      durationSeconds: 1800,
                      availableActions: [],
                    },
                    {
                      itemId: 'item-2',
                      title: 'Push feat/cache #81249',
                      startedAt: '2026-12-17T14:00:00.000Z',
                      endedAt: '2026-12-17T14:30:00.000Z',
                      durationSeconds: 1800,
                      availableActions: [],
                    },
                  ],
                },
              ],
            }),
        },
        timeEntries: {
          list: async () => Either.success([]),
          createSuggestion: async (
            workspaceId: string,
            payload: LocalEntryInput,
            operation: LocalOperationIdentity,
          ) => {
            expect(workspaceId).toBe('ws-1')
            createdSuggestions.push({ payload, operation })

            return Either.success({
              id: operation.entryId,
              taskId: payload.taskId,
              timeSpentSeconds: payload.timeSpentSeconds,
              status: 'suggestion',
              source: 'addon',
              createdAt: '2026-12-17T09:30:00.000Z',
              updatedAt: '2026-12-17T09:30:00.000Z',
            } as unknown as TimeEntryRecordDTO)
          },
        },
        timer: {
          getActiveEntry: async () => Either.success(null),
        },
        punch: {
          getDay: async () => Either.success(null),
        },
      },
      host: {
        storage: {
          get: async (scope: unknown, key: string) => {
            expect(scope).toBeDefined()
            return Either.success(storageMap.get(key) ?? null)
          },
          set: async (scope: unknown, key: string, value: string) => {
            expect(scope).toBeDefined()
            storageMap.set(key, value)
            return Either.success()
          },
        },
      },
    } as unknown as AddonContext

    const repo = new MemoryStorageRepository(context.host.storage)
    const engine = new IssueTrackerEngine(context, repo, new NullSemanticScorer())

    const firstRun = await engine.runForWorkspace(
      'ws-1',
      DEFAULT_AUTO_SUGGEST_CONFIG,
      '2026-12-17',
    )

    expect(firstRun.isSuccess()).toBe(true)
    expect(firstRun.isSuccess() && firstRun.success.createdCount).toBe(1)
    expect(createdSuggestions).toHaveLength(1)
    expect(createdSuggestions[0].payload.taskId).toBe('81249')
    expect(createdSuggestions[0].payload.timeSpentSeconds).toBe(0)
    expect(createdSuggestions[0].payload.comments).toBeUndefined()
    expect(createdSuggestions[0].payload.status).toBe('suggestion')

    const secondRun = await engine.runForWorkspace(
      'ws-1',
      DEFAULT_AUTO_SUGGEST_CONFIG,
      '2026-12-17',
    )

    expect(secondRun.isSuccess()).toBe(true)
    expect(secondRun.isSuccess() && secondRun.success.createdCount).toBe(0)
    expect(createdSuggestions).toHaveLength(1)
  })
})
