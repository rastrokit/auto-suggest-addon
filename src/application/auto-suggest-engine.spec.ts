import {
  type AddonContext,
  AppError,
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

  it('produces zero false suggestions on unworked Saturday 2026-12-19 with YouTube and Rastro chat timeline', async () => {
    const storageMap = new Map<string, string>()
    const createdSuggestions: LocalEntryInput[] = []

    const tasks: CoreTask[] = [
      {
        workspaceId: 'ws-sat',
        connectionInstanceId: 'conn-1',
        dataSourceId: 'redmine',
        taskId: '81543',
        title: 'ERP V2 > CUSTOMIZACAO LOCAL > PAINEL DE AGENDAMENTO | MENU HANGFIRE ILEGIVEL',
        description: 'Falha de exibicao de pontos no Google Chrome ao abrir painel',
        status: { id: '1', name: 'In Progress' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      },
      {
        workspaceId: 'ws-sat',
        connectionInstanceId: 'conn-1',
        dataSourceId: 'redmine',
        taskId: '81073',
        title: 'ERP V2 > CONTABILIDADE > CRIAR DASHBOARD DO MODULO',
        projectName: 'DEMANDAS FISCAIS E CONTABEIS',
        description: 'Hoje para bater dados de mini-grafico e index de apuracao.',
        status: { id: '1', name: 'In Progress' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      },
      {
        workspaceId: 'ws-sat',
        connectionInstanceId: 'conn-1',
        dataSourceId: 'redmine',
        taskId: '76616',
        title: 'ERP - SUPRIMENTOS - RECEBIMENTO - REGISTRO DE ENTREGAS',
        projectName: 'ERP ADM',
        description: 'Leitura de pedidos e cargas por hora hoje.',
        status: { id: '1', name: 'In Progress' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      },
      {
        workspaceId: 'ws-sat',
        connectionInstanceId: 'conn-1',
        dataSourceId: 'redmine',
        taskId: '80714',
        title: 'API | FRIGOSOFT 2.0 | COLETOR | ROMANEIO DE COMPRA | RECURSO DE PESAGEM DUPLA',
        description: 'Fluxo de pesagem dupla com leitura de volume e pedidos.',
        status: { id: '1', name: 'In Progress' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      },
    ]

    const sat0010 = new Date(2026, 11, 19, 0, 10, 0).toISOString()
    const sat0035 = new Date(2026, 11, 19, 0, 35, 0).toISOString()
    const sat0210 = new Date(2026, 11, 19, 2, 10, 0).toISOString()
    const sat0240 = new Date(2026, 11, 19, 2, 40, 0).toISOString()

    const context = {
      core: {
        connections: {
          list: async () =>
            Either.success([
              {
                workspaceId: 'ws-sat',
                connectionInstanceId: 'conn-1',
                addonId: 'redmine',
                connectionProfileId: 'redmine',
                cardinality: 'multi',
                status: 'connected',
                identity: null,
                capabilities: ['dataSource'],
              },
            ] satisfies CoreConnection[]),
        },
        tasks: {
          list: async () => Either.success({ tasks, hasMore: false }),
          get: async () => Either.failure(AppError.NotFound('TASK_NOT_FOUND')),
          search: async () => Either.success({ tasks: [], hasMore: false }),
        },
        observer: {
          getTimeline: async () =>
            Either.success({
              date: '2026-12-19',
              idleIntervals: [],
              tracks: [
                {
                  addonId: 'rastrokit-antigravity',
                  addonName: 'Antigravity',
                  totalSeconds: 1500,
                  items: [
                    {
                      itemId: 'ag-1',
                      title: 'Antigravity: aponte minhas horas no Rastro hoje, bater a carga horaria',
                      subtitle: 'addons-manifest, metric • 5 comandos, 11 leituras • 14 pedidos',
                      startedAt: sat0010,
                      endedAt: sat0035,
                      durationSeconds: 1500,
                      availableActions: [],
                    },
                  ],
                },
                {
                  addonId: 'rastrokit-window-watcher',
                  addonName: 'Window Watcher',
                  totalSeconds: 1800,
                  items: [
                    {
                      itemId: 'ww-1',
                      title: 'chrome — CHARLES FOI ROUBADO NA PESAGEM! - YouTube - Google Chrome',
                      subtitle: 'Capturado (15 min 0s)',
                      startedAt: sat0210,
                      endedAt: sat0240,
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
          createSuggestion: async (_ws: string, payload: LocalEntryInput) => {
            createdSuggestions.push(payload)

            return Either.success({ id: 'unexpected' } as unknown as TimeEntryRecordDTO)
          },
        },
        timer: { getActiveEntry: async () => Either.success(null) },
        punch: {
          getDay: async () =>
            Either.success({ date: '2026-12-19', dayStatus: 'normal', marks: [] }),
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
      },
    } as unknown as AddonContext

    const engine = new IssueTrackerEngine(
      context,
      new MemoryStorageRepository(context.host.storage),
      new NullSemanticScorer(),
    )

    const result = await engine.runForWorkspace(
      'ws-sat',
      DEFAULT_AUTO_SUGGEST_CONFIG,
      '2026-12-19',
    )

    expect(result.isSuccess()).toBe(true)
    expect(result.isSuccess() && result.success.createdCount).toBe(0)
    expect(createdSuggestions).toHaveLength(0)
  })

  it('handles disabled config, failures, cursor skip, explicit lookup fallbacks, and score updates', async () => {
    const taskA: CoreTask = {
      workspaceId: 'ws-1',
      connectionInstanceId: 'conn-1',
      dataSourceId: 'redmine',
      taskId: '81249',
      title: 'Implementar cache local',
      status: { id: '1', name: 'In Progress' },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z',
    }
    const taskB: CoreTask = {
      ...taskA,
      taskId: '81300',
      title: 'Correcao webhook pagamentos',
    }
    const taskC: CoreTask = {
      ...taskA,
      taskId: '81400',
      title: 'Habito diario revisao',
    }

    const storageMap = new Map<string, string>()
    let connectionsResult: Either<AppError, CoreConnection[]> = Either.failure(
      AppError.Internal('CONN_FAIL'),
    )
    let storageFail = false
    let entriesResult: Either<AppError, TimeEntryRecordDTO[]> = Either.success([])
    let historyEntries: TimeEntryRecordDTO[] = []
    let timelineResult: Either<AppError, object> = Either.success({
      date: '2026-12-17',
      idleIntervals: [],
      tracks: [],
    })
    let tasksListResult: Either<AppError, { tasks: CoreTask[]; hasMore: boolean }> =
      Either.success({ tasks: [taskA, taskC], hasMore: false })
    let taskSearchResult: Either<AppError, { tasks: CoreTask[]; hasMore: boolean }> =
      Either.success({ tasks: [taskB], hasMore: false })
    let createSuggestionResult: Either<AppError, TimeEntryRecordDTO> = Either.failure(
      AppError.Internal('CREATE_FAIL'),
    )
    let punchFail = false

    const conn: CoreConnection = {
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
        connections: { list: async () => connectionsResult },
        tasks: {
          list: async () => tasksListResult,
          get: async () => Either.failure(AppError.NotFound('MISSING')),
          search: async () => taskSearchResult,
        },
        observer: { getTimeline: async () => timelineResult },
        timeEntries: {
          list: async (_ws: string, q: { startDate: string }) =>
            q.startDate.startsWith('2026-12-10')
              ? historyEntries.length > 0
                ? Either.success(historyEntries)
                : Either.failure(AppError.Internal('HIST_FAIL'))
              : entriesResult,
          createSuggestion: async () => createSuggestionResult,
        },
        punch: {
          getDay: async () =>
            punchFail
              ? Either.failure(AppError.Internal('PUNCH_FAIL'))
              : Either.success({ date: '2026-12-17', dayStatus: 'off_day', marks: [] }),
        },
      },
      host: {
        storage: {
          get: async (_s: unknown, key: string) =>
            storageFail
              ? Either.failure(AppError.Internal('GET_FAIL'))
              : Either.success(storageMap.get(key) ?? null),
          set: async (_s: unknown, key: string, v: string) => {
            storageMap.set(key, v)

            return Either.success()
          },
        },
      },
    } as unknown as AddonContext

    const engine = new IssueTrackerEngine(
      context,
      new MemoryStorageRepository(context.host.storage),
      new NullSemanticScorer(),
    )

    // 1. Disabled config
    const disabledRes = await engine.runForWorkspace(
      'ws-1',
      { ...DEFAULT_AUTO_SUGGEST_CONFIG, enabled: false },
      '2026-12-17',
    )
    expect(disabledRes.isSuccess() && disabledRes.success.createdCount).toBe(0)

    // 2. Connections failure
    const connFailRes = await engine.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')
    expect(connFailRes.isSuccess() && connFailRes.success.tasksCount).toBe(0)

    // 3. No connected connection
    connectionsResult = Either.success([{ ...conn, status: 'disconnected' }])
    const noConnRes = await engine.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')
    expect(noConnRes.isSuccess() && noConnRes.success.tasksCount).toBe(0)

    connectionsResult = Either.success([conn])

    // 4. Storage failure
    storageFail = true
    const stFail = await engine.runForLookbackDays('ws-1', { ...DEFAULT_AUTO_SUGGEST_CONFIG, lookbackDays: 0 })
    expect(stFail.isFailure()).toBe(true)
    storageFail = false

    // 5. timeEntries failure
    entriesResult = Either.failure(AppError.Internal('ENTRIES_FAIL'))
    expect((await engine.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')).isFailure()).toBe(true)
    entriesResult = Either.success([])

    // 6. timeline failure
    timelineResult = Either.failure(AppError.Internal('TL_FAIL'))
    expect((await engine.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')).isFailure()).toBe(true)

    // 7. off_day punch + empty tasks
    punchFail = true
    tasksListResult = Either.failure(AppError.Internal('TASK_LIST_FAIL'))
    timelineResult = Either.success({ date: '2026-12-17', idleIntervals: [], tracks: [] })
    const noTasks = await engine.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')
    expect(noTasks.isSuccess() && noTasks.success.tasksCount).toBe(0)

    // 8. Empty blocks on off_day
    punchFail = false
    tasksListResult = Either.success({ tasks: [taskA], hasMore: false })
    const offDay = await engine.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')
    expect(offDay.isSuccess() && offDay.success.createdCount).toBe(0)

    // 9. createSuggestion failure propagates lastError in runForLookbackDays, search failure fallback, habit + score update
    historyEntries = [
      { id: 'h1', taskId: '81400', status: 'finished', startDate: '2026-12-14T10:00:00.000Z' } as unknown as TimeEntryRecordDTO,
      { id: 'h2', taskId: '81400', status: 'finished', startDate: '2026-12-15T10:00:00.000Z' } as unknown as TimeEntryRecordDTO,
      { id: 'h3', taskId: '81400', status: 'finished', startDate: '2026-12-16T10:00:00.000Z' } as unknown as TimeEntryRecordDTO,
    ]
    punchFail = true
    tasksListResult = Either.success({ tasks: [taskA, taskC], hasMore: false })
    timelineResult = Either.success({
      date: '2026-12-17',
      idleIntervals: [],
      tracks: [
        {
          addonId: 'git',
          addonName: 'Git',
          totalSeconds: 3600,
          items: [
            {
              itemId: 'i1',
              title: 'Cache local implementar ajustes',
              startedAt: '2026-12-17T09:00:00.000Z',
              endedAt: '2026-12-17T09:20:00.000Z',
              durationSeconds: 1200,
              availableActions: [],
            },
            {
              itemId: 'i2',
              title: 'Work #81249',
              startedAt: '2026-12-17T10:00:00.000Z',
              endedAt: '2026-12-17T10:20:00.000Z',
              durationSeconds: 1200,
              availableActions: [],
            },
            {
              itemId: 'i3',
              title: 'Check #81300',
              startedAt: '2026-12-17T11:00:00.000Z',
              endedAt: '2026-12-17T11:20:00.000Z',
              durationSeconds: 1200,
              availableActions: [],
            },
          ],
        },
      ],
    })
    taskSearchResult = Either.failure(AppError.Internal('SEARCH_FAIL'))
    const failCreate = await engine.runForLookbackDays('ws-1', { ...DEFAULT_AUTO_SUGGEST_CONFIG, lookbackDays: 0 })
    expect(failCreate.isSuccess() && failCreate.success.lastError).toBe('CREATE_FAIL')

    // 10. Direct tasks.get hit, tasks.search hit, cursor skip, and default date runForWorkspace
    let createdCount = 0
    createSuggestionResult = Either.success({
      id: 'ok-1',
      taskId: '81249',
      status: 'suggestion',
    } as unknown as TimeEntryRecordDTO)

    const engineWithDirect = new IssueTrackerEngine(
      {
        ...context,
        core: {
          ...context.core,
          tasks: {
            list: async () => Either.success({ tasks: [], hasMore: false }),
            get: async (req: { taskId: string }) =>
              req.taskId === '81249'
                ? Either.success(taskA)
                : Either.failure(AppError.NotFound('NOPE')),
            search: async (req: { search?: string }) =>
              Either.success({
                tasks: req.search === '81300' ? [taskB] : [],
                hasMore: false,
              }),
          },
          timeEntries: {
            list: async (_ws: string, q: { startDate: string }) =>
              q.startDate.startsWith('2026-12-10')
                ? Either.success([])
                : Either.success([
                    {
                      id: 'existing-1',
                      taskId: '81300',
                      status: 'finished',
                    } as unknown as TimeEntryRecordDTO,
                  ]),
            createSuggestion: async () => {
              createdCount += 1

              return createSuggestionResult
            },
          },
          observer: {
            getTimeline: async () =>
              Either.success({
                date: '2026-12-17',
                idleIntervals: [],
                tracks: [
                  {
                    addonId: 'git',
                    addonName: 'Git',
                    totalSeconds: 3600,
                    items: [
                      {
                        itemId: 'i1',
                        title: 'Implementar cache #81249',
                        startedAt: '2026-12-17T09:00:00.000Z',
                        endedAt: '2026-12-17T09:20:00.000Z',
                        durationSeconds: 1200,
                        availableActions: [],
                      },
                      {
                        itemId: 'i2',
                        title: 'Other #81300',
                        startedAt: '2026-12-17T10:00:00.000Z',
                        endedAt: '2026-12-17T10:20:00.000Z',
                        durationSeconds: 1200,
                        availableActions: [],
                      },
                    ],
                  },
                ],
              }),
          },
          punch: { getDay: async () => Either.success(null) },
        },
      } as unknown as AddonContext,
      new MemoryStorageRepository(context.host.storage),
      new NullSemanticScorer(),
    )

    const rDirect = await engineWithDirect.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')
    expect(rDirect.isSuccess() && rDirect.success.createdCount).toBe(1)
    expect(createdCount).toBe(1)

    // Cursor skips re-processing when maxSignalAtMs <= lastProcessedForDate
    const rCursorSkip = await engineWithDirect.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')
    expect(rCursorSkip.isSuccess() && rCursorSkip.success.evaluatedBlocks).toBe(0)

    // Run with default referenceDate
    const rDefaultDate = await engineWithDirect.runForWorkspace('ws-1', DEFAULT_AUTO_SUGGEST_CONFIG)
    expect(rDefaultDate.isSuccess()).toBe(true)

    // Habit deduplication when matched block already covers habit task + dismissed issueKey skip
    const habitStorageMap = new Map<string, string>()
    habitStorageMap.set(
      'auto-suggest:v1:memory',
      JSON.stringify({
        generation: 0,
        lastProcessedByDate: {},
        contextWeights: {},
        publishedSuggestions: [
          {
            entryId: 'pending-sug-1',
            commandId: 'cmd-pending-1',
            issueKey: 'ws-dup:2026-12-17:81300',
            workspaceId: 'ws-dup',
            date: '2026-12-17',
            taskId: '81300',
            contextKeys: ['habit:daily_habit'],
            createdAt: '2026-12-17T08:00:00.000Z',
          },
        ],
        dismissedIssueKeys: ['ws-dup:2026-12-17:81249'],
      }),
    )

    const habitEngine = new IssueTrackerEngine(
      {
        ...context,
        core: {
          ...context.core,
          tasks: {
            list: async () => Either.success({ tasks: [taskA, taskB], hasMore: false }),
            get: async () => Either.failure(AppError.NotFound('NOPE')),
            search: async () => Either.success({ tasks: [], hasMore: false }),
          },
          timeEntries: {
            list: async (_ws: string, q: { startDate: string }) =>
              q.startDate.startsWith('2026-12-10')
                ? Either.success([
                    { id: 'ha1', taskId: '81249', status: 'finished', startDate: '2026-12-14T10:00:00.000Z' },
                    { id: 'ha2', taskId: '81249', status: 'finished', startDate: '2026-12-15T10:00:00.000Z' },
                    { id: 'ha3', taskId: '81249', status: 'finished', startDate: '2026-12-16T10:00:00.000Z' },
                    { id: 'hb1', taskId: '81300', status: 'finished', startDate: '2026-12-14T11:00:00.000Z' },
                    { id: 'hb2', taskId: '81300', status: 'finished', startDate: '2026-12-15T11:00:00.000Z' },
                    { id: 'hb3', taskId: '81300', status: 'finished', startDate: '2026-12-16T11:00:00.000Z' },
                  ] as unknown as TimeEntryRecordDTO[])
                : Either.success([
                    {
                      id: 'pending-sug-1',
                      taskId: '81300',
                      status: 'suggestion',
                    } as unknown as TimeEntryRecordDTO,
                  ]),
            createSuggestion: async () => createSuggestionResult,
          },
          observer: {
            getTimeline: async () =>
              Either.success({
                date: '2026-12-17',
                idleIntervals: [],
                tracks: [
                  {
                    addonId: 'git',
                    addonName: 'Git',
                    totalSeconds: 1800,
                    items: [
                      {
                        itemId: 'd1',
                        title: 'Cache #81249',
                        startedAt: '2026-12-17T09:00:00.000Z',
                        endedAt: '2026-12-17T09:20:00.000Z',
                        durationSeconds: 1200,
                        availableActions: [],
                      },
                    ],
                  },
                ],
              }),
          },
          punch: { getDay: async () => Either.success(null) },
        },
        host: {
          storage: {
            get: async (_s: unknown, key: string) =>
              Either.success(habitStorageMap.get(key) ?? null),
            set: async (_s: unknown, key: string, v: string) => {
              habitStorageMap.set(key, v)

              return Either.success()
            },
          },
        },
      } as unknown as AddonContext,
      new MemoryStorageRepository({
        get: async (scope: unknown, key: string) => {
          void scope

          return Either.success(habitStorageMap.get(key) ?? null)
        },
        set: async (scope: unknown, key: string, value: string) => {
          void scope
          habitStorageMap.set(key, value)

          return Either.success()
        },
      } as unknown as AddonContext['host']['storage']),
      new NullSemanticScorer(),
    )

    const rHabit = await habitEngine.runForWorkspace('ws-dup', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-17')
    expect(rHabit.isSuccess() && rHabit.success.createdCount).toBe(0)
  })

  it('skips creating suggestions when punchDay worked quota is already covered, without imposing an 8h cap when punchDay is null', async () => {
    const makeClosedDayEngine = (punchDayValue: {
      readonly dayStatus: string
      readonly workedSeconds: number
      readonly expectedWorkSeconds: number
      readonly marks: readonly { readonly timestamp: string; readonly kind: string }[]
    } | null) => {
      const storageMap = new Map<string, string>()
      const created: LocalEntryInput[] = []
      const taskExplicit: CoreTask = {
        workspaceId: 'ws-closed',
        connectionInstanceId: 'conn-1',
        dataSourceId: 'tracker',
        taskId: '81249',
        title: 'Implementar cache local',
        status: { id: '1', name: 'In Progress' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      }
      const taskOther: CoreTask = {
        workspaceId: 'ws-closed',
        connectionInstanceId: 'conn-1',
        dataSourceId: 'tracker',
        taskId: '81300',
        title: 'Outra demanda do dia',
        status: { id: '1', name: 'In Progress' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
      }

      const ctx = {
        core: {
          connections: {
            list: async () =>
              Either.success([
                {
                  workspaceId: 'ws-closed',
                  connectionInstanceId: 'conn-1',
                  addonId: 'tracker',
                  connectionProfileId: 'tracker',
                  cardinality: 'multi',
                  status: 'connected',
                  identity: null,
                  capabilities: ['dataSource'],
                },
              ]),
          },
          tasks: {
            list: async () => Either.success({ tasks: [taskExplicit, taskOther], hasMore: false }),
            get: async () => Either.success(taskExplicit),
            search: async () => Either.success({ tasks: [], hasMore: false }),
          },
          observer: {
            getTimeline: async () =>
              Either.success({
                date: '2026-12-18',
                idleIntervals: [],
                tracks: [
                  {
                    addonId: 'editor',
                    addonName: 'Editor',
                    totalSeconds: 1800,
                    items: [
                      {
                        itemId: 'e1',
                        title: 'Implementar cache #81249',
                        startedAt: '2026-12-18T14:00:00.000Z',
                        endedAt: '2026-12-18T14:30:00.000Z',
                        durationSeconds: 1800,
                        availableActions: [],
                      },
                    ],
                  },
                ],
              }),
          },
          timeEntries: {
            list: async (_ws: string, q: { startDate: string }) =>
              q.startDate.startsWith('2026-12-11')
                ? Either.success([])
                : Either.success([
                    {
                      id: 'logged-1',
                      taskId: '81300',
                      timeSpentSeconds: 28800,
                      status: 'finished',
                      startDate: '2026-12-18T12:00:00.000Z',
                      endDate: '2026-12-18T12:00:00.000Z',
                      createdAt: '2026-12-18T21:00:00.000Z',
                    } as unknown as TimeEntryRecordDTO,
                  ]),
            createSuggestion: async (_ws: string, payload: LocalEntryInput, op: LocalOperationIdentity) => {
              created.push(payload)
              return Either.success({
                id: op.entryId,
                taskId: payload.taskId,
                status: 'suggestion',
              } as unknown as TimeEntryRecordDTO)
            },
          },
          timer: { getActiveEntry: async () => Either.success(null) },
          punch: { getDay: async () => Either.success(punchDayValue) },
        },
        host: {
          storage: {
            get: async (_s: unknown, key: string) => Either.success(storageMap.get(key) ?? null),
            set: async (_s: unknown, key: string, v: string) => {
              storageMap.set(key, v)
              return Either.success()
            },
          },
        },
      } as unknown as AddonContext

      return {
        engine: new IssueTrackerEngine(ctx, new MemoryStorageRepository(ctx.host.storage), new NullSemanticScorer()),
        created,
        storageMap,
      }
    }

    // With punchDay worked/expected covered -> 0 suggestions
    const withPunch = makeClosedDayEngine({
      dayStatus: 'normal',
      workedSeconds: 28800,
      expectedWorkSeconds: 28800,
      marks: [
        { timestamp: '2026-12-18T11:00:00.000Z', kind: 'clock_in' },
        { timestamp: '2026-12-18T20:00:00.000Z', kind: 'clock_out' },
      ],
    })
    const closedRes = await withPunch.engine.runForWorkspace('ws-closed', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-18')
    expect(closedRes.isSuccess() && closedRes.success.createdCount).toBe(0)
    expect(withPunch.created).toHaveLength(0)

    // Without punchDay (solo dev > 8h) -> still suggests uncovered task
    const withoutPunch = makeClosedDayEngine(null)
    const soloRes = await withoutPunch.engine.runForWorkspace('ws-closed', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-18')
    expect(soloRes.isSuccess() && soloRes.success.createdCount).toBe(1)
  })

  it('advances lastProcessedByDate even when a day produces zero work blocks', async () => {
    const storageMap = new Map<string, string>()
    const satStartIso = new Date(2026, 11, 19, 10, 0, 0).toISOString()
    const satEndIso = new Date(2026, 11, 19, 10, 30, 0).toISOString()
    const satEndMs = Date.parse(satEndIso)

    const ctx = {
      core: {
        connections: {
          list: async () =>
            Either.success([
              {
                workspaceId: 'ws-sat-cursor',
                connectionInstanceId: 'conn-1',
                addonId: 'tracker',
                connectionProfileId: 'tracker',
                cardinality: 'multi',
                status: 'connected',
                identity: null,
                capabilities: ['dataSource'],
              },
            ]),
        },
        tasks: {
          list: async () =>
            Either.success({
              tasks: [
                {
                  workspaceId: 'ws-sat-cursor',
                  connectionInstanceId: 'conn-1',
                  dataSourceId: 'tracker',
                  taskId: '81249',
                  title: 'Implementar cache',
                  status: { id: '1', name: 'In Progress' },
                  createdAt: '2026-12-01T00:00:00.000Z',
                  updatedAt: '2026-12-19T00:00:00.000Z',
                },
              ],
              hasMore: false,
            }),
          get: async () => Either.failure(AppError.NotFound('NO')),
          search: async () => Either.success({ tasks: [], hasMore: false }),
        },
        observer: {
          getTimeline: async () =>
            Either.success({
              date: '2026-12-19',
              idleIntervals: [],
              tracks: [
                {
                  addonId: 'window',
                  addonName: 'Window',
                  totalSeconds: 1800,
                  items: [
                    {
                      itemId: 'sat-1',
                      title: 'chrome — YouTube',
                      startedAt: satStartIso,
                      endedAt: satEndIso,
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
          createSuggestion: async () => Either.failure(AppError.Internal('SHOULD_NOT_CREATE')),
        },
        timer: { getActiveEntry: async () => Either.success(null) },
        punch: { getDay: async () => Either.success(null) },
      },
      host: {
        storage: {
          get: async (_s: unknown, key: string) => Either.success(storageMap.get(key) ?? null),
          set: async (_s: unknown, key: string, v: string) => {
            storageMap.set(key, v)
            return Either.success()
          },
        },
      },
    } as unknown as AddonContext

    const engine = new IssueTrackerEngine(ctx, new MemoryStorageRepository(ctx.host.storage), new NullSemanticScorer())
    await engine.runForWorkspace('ws-sat-cursor', DEFAULT_AUTO_SUGGEST_CONFIG, '2026-12-19')

    const saved = JSON.parse(storageMap.get('auto-suggest:v1:memory') ?? '{}') as {
      lastProcessedByDate?: Record<string, number>
    }
    expect(saved.lastProcessedByDate?.['2026-12-19']).toBe(satEndMs)
  })
})
