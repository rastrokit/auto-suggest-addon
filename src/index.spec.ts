import {
  type AddonContext,
  type AddonSettingsSchema,
  type AddonSettingsValues,
  AppError,
  Either,
} from '@rastrokit/sdk'
import { describe, expect, it, vi } from 'vitest'

import { IssueTrackerAddon } from './index'

interface RegisteredSettings {
  schema: AddonSettingsSchema
  onApply: (ctx: {
    values: AddonSettingsValues
    scope: { kind: 'global' | 'workspace'; workspaceId?: string }
  }) => Promise<Either<AppError, void>>
  operationalActionHandlers: Record<
    string,
    (req: {
      scope: { kind: 'global' | 'workspace'; workspaceId?: string }
    }) => Promise<Either<AppError, void>>
  >
}

function createAddonContextHarness() {
  let registeredSettings: RegisteredSettings | null = null
  const commands = new Map<string, (target?: string) => Promise<object>>()
  const unregisteredCommands: string[] = []
  const listeners = new Map<string, Array<() => Promise<void>>>()
  const storageMap = new Map<string, string>()

  let listWorkspacesResult: Either<AppError, Array<{ id: string }>> = Either.success([
    { id: 'ws-1' },
  ])
  let connectionsImpl: () => Promise<Either<AppError, never[]>> = async () =>
    Either.success([])

  const context = {
    contributions: {
      settings: {
        register: (schema: AddonSettingsSchema, handlers: RegisteredSettings) => {
          registeredSettings = { ...handlers, schema }
        },
      },
      commands: {
        register: (id: string, handler: (target?: string) => Promise<object>) => {
          commands.set(id, handler)
        },
        unregister: (id: string) => {
          unregisteredCommands.push(id)
        },
      },
    },
    host: {
      storage: {
        get: async (_scope: unknown, key: string) =>
          Either.success(storageMap.get(key) ?? null),
        set: async (_scope: unknown, key: string, value: string) => {
          storageMap.set(key, value)

          return Either.success()
        },
      },
      events: {
        on: (eventName: string, handler: () => Promise<void>) => {
          const list = listeners.get(eventName) ?? []
          list.push(handler)
          listeners.set(eventName, list)

          return () => {
            listeners.delete(eventName)
          }
        },
      },
    },
    core: {
      workspaces: {
        list: async () => listWorkspacesResult,
      },
      connections: {
        list: async () => connectionsImpl(),
      },
      timeEntries: {
        list: async () => Either.success([]),
      },
      observer: {
        getTimeline: async () =>
          Either.success({ date: '2026-12-17', tracks: [], idleIntervals: [] }),
      },
      punch: {
        getDay: async () => Either.success(null),
      },
      tasks: {
        list: async () => Either.success({ tasks: [], hasMore: false }),
      },
    },
  } as unknown as AddonContext

  return {
    context,
    getSettings: () => registeredSettings,
    commands,
    unregisteredCommands,
    listeners,
    setWorkspacesResult: (res: Either<AppError, Array<{ id: string }>>) => {
      listWorkspacesResult = res
    },
  }
}

describe('IssueTrackerAddon', () => {
  it('registers schema, commands, host events, and handles settings switches & run commands', async () => {
    const addon = new IssueTrackerAddon()
    const harness = createAddonContextHarness()

    await addon.activate(harness.context)

    const settings = harness.getSettings()
    expect(settings).not.toBeNull()
    expect(settings?.schema).toHaveLength(1)

    await settings?.onApply({
      values: { enabled: false, lookbackDays: 10, matchingMode: 'semantic' },
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
    })

    await settings?.onApply({
      values: { enabled: true, lookbackDays: -1, matchingMode: 'fast' },
      scope: { kind: 'global' },
    })

    await settings?.onApply({
      values: {},
      scope: { kind: 'global' },
    })

    await settings?.operationalActionHandlers['auto-suggest.run-now']({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
    })
    await settings?.operationalActionHandlers['auto-suggest.run-now']({
      scope: { kind: 'global' },
    })

    const runNowCmd = harness.commands.get('auto-suggest.run-now')
    const clearCmd = harness.commands.get('auto-suggest.clear-dismissed')

    expect(runNowCmd).toBeDefined()
    expect(clearCmd).toBeDefined()

    const r1 = await runNowCmd?.('ws-1')
    const r2 = await runNowCmd?.()
    const c1 = await clearCmd?.('ws-1')
    const c2 = await clearCmd?.()

    expect(r1).toHaveProperty('summaries')
    expect(r2).toHaveProperty('summaries')
    expect(c1).toMatchObject({ cleared: 1 })
    expect(c2).toMatchObject({ cleared: 1 })

    harness.setWorkspacesResult(Either.failure(AppError.Internal('WS_FAIL')))
    const cFail = await clearCmd?.()
    expect(cFail).toEqual({ cleared: 0, summaries: [] })

    for (const ev of ['timer:stop', 'system:idle', 'system:active', 'workspace:changed']) {
      for (const listener of harness.listeners.get(ev) ?? []) {
        await listener()
      }
    }

    await addon.deactivate()
    expect(harness.unregisteredCommands).toEqual([
      'auto-suggest.run-now',
      'auto-suggest.clear-dismissed',
    ])

    const cAfterDeactivate = await clearCmd?.('ws-1')
    expect(cAfterDeactivate).toEqual({ cleared: 0, summaries: [] })
  })

  it('handles re-entrant workspace lock and engine errors gracefully', async () => {
    const addon = new IssueTrackerAddon()
    const harness = createAddonContextHarness()
    await addon.activate(harness.context)

    const engineMock = {
      runForLookbackDays: vi
        .fn()
        .mockResolvedValueOnce(
          Either.failure(AppError.Internal('LOOKBACK_FAILED')),
        ),
    }

    // Trigger failure branch
    const privateAddon = addon as unknown as {
      engine: { runForLookbackDays: () => Promise<Either<AppError, object>> } | null
      runningWorkspaces: Set<string>
      triggerAllWorkspaces: () => Promise<unknown[]>
      triggerForWorkspace: (id: string) => Promise<unknown>
    }

    privateAddon.engine = engineMock
    const failSummary = await privateAddon.triggerForWorkspace('ws-1')
    expect(failSummary).toEqual({ workspaceId: 'ws-1', error: 'LOOKBACK_FAILED' })

    privateAddon.runningWorkspaces.add('ws-1')
    const lockedSummary = await privateAddon.triggerForWorkspace('ws-1')
    expect(lockedSummary).toEqual({
      workspaceId: 'ws-1',
      error: 'ALREADY_RUNNING_OR_NO_ENGINE',
    })
    privateAddon.runningWorkspaces.delete('ws-1')

    await addon.deactivate()
    const noCtx = await privateAddon.triggerAllWorkspaces()
    expect(noCtx).toEqual([{ workspaceId: 'none', error: 'NO_ACTIVE_CONTEXT' }])
  })

  it('targets only the active or event workspace when multiple workspaces exist instead of waking idle workspaces', async () => {
    const addon = new IssueTrackerAddon()
    const harness = createAddonContextHarness()
    const listedWorkspaces: string[] = []

    harness.setWorkspacesResult(Either.success([{ id: 'ws-1' }, { id: 'ws-2' }]))
    harness.context.core.connections.list = vi.fn(async (workspaceId: string) => {
      listedWorkspaces.push(workspaceId)
      return Either.success([])
    })

    await addon.activate(harness.context)
    // Multi-workspace boot must not scan every closed workspace
    expect(listedWorkspaces).toEqual([])

    const emit = async (eventName: string, payload?: unknown) => {
      for (const listener of harness.listeners.get(eventName) ?? []) {
        await (listener as (arg?: unknown) => Promise<void>)(payload)
      }
    }

    await emit('workspace:changed', { currentWorkspaceId: 'ws-2' })
    expect(listedWorkspaces).toEqual(['ws-2', 'ws-2'])

    listedWorkspaces.length = 0
    await emit('system:idle', { idleMinutes: 5 })
    await emit('system:active', { idleMinutes: 5 })
    await emit('timer:stop', { workspaceId: 'ws-1', currentSeconds: 60 })
    expect(listedWorkspaces).toEqual(['ws-2', 'ws-2', 'ws-2', 'ws-2', 'ws-1', 'ws-1'])

    await addon.deactivate()
  })
})
