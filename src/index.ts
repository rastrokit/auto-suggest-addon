import {
  type AddonContext,
  type AddonSettingsSchema,
  type AddonSettingsValues,
  Either,
  type IAddon,
} from '@rastrokit/sdk'

import {
  IssueTrackerEngine,
  type IssueTrackerRunSummary,
} from './application/auto-suggest-engine'
import { MemoryStorageRepository } from './application/storage-repository'
import { type ISemanticScorer, NullSemanticScorer } from './domain/semantic-scorer'
import {
  type AutoSuggestConfig,
  DEFAULT_AUTO_SUGGEST_CONFIG,
  type MatchingMode,
} from './domain/types'
import { OnnxSemanticScorer } from './infrastructure/onnx-semantic-scorer'

const RUN_NOW_COMMAND_ID = 'auto-suggest.run-now'
const CLEAR_DISMISSED_COMMAND_ID = 'auto-suggest.clear-dismissed'

function buildSettingsSchema(): AddonSettingsSchema {
  return [
    {
      id: 'general',
      label: 'Auto Suggest',
      description:
        'Identifica automaticamente as issues unicas trabalhadas na timeline do Observar e cria uma sugestao (0h) por issue na tela de Entrada de Tempo.',
      groups: [
        {
          id: 'overview',
          label: 'Como funciona',
          fields: [
            {
              id: 'overviewCard',
              type: 'info-card',
              label: 'Sugestao de issues sem duplicatas',
              display: {
                title: '1 sugestao por issue no dia',
                message:
                  'Processa localmente sua timeline e adiciona apenas issues unicas que ainda nao tenham apontamento ou sugestao no dia, com 00:00:00 para voce preencher o tempo.',
              },
            },
          ],
        },
        {
          id: 'general-period',
          label: 'Periodo e execucao',
          description:
            'Controle se o motor roda automaticamente e quantos dias anteriores devem ser analisados.',
          fields: [
            {
              id: 'enabled',
              type: 'boolean',
              label: 'Sugerir issues automaticamente',
              description:
                'Mantem as sugestoes de issues atualizadas em segundo plano.',
              defaultValue: true,
            },
            {
              id: 'lookbackDays',
              type: 'number',
              label: 'Dias anteriores para buscar issues',
              description:
                '0 = somente hoje, 1 = hoje e ontem, ate 7 dias atras. Issues ja apontadas ou dispensadas nao se repetem.',
              defaultValue: 1,
              min: 0,
              max: 7,
              step: 1,
            },
            {
              id: 'runNowButton',
              type: 'button',
              label: 'Buscar issues agora',
              actionId: RUN_NOW_COMMAND_ID,
              variant: 'secondary',
              description:
                'Executa imediatamente a busca de issues na janela de dias configurada.',
            },
          ],
        },
        {
          id: 'matching-engine',
          label: 'Motor de associacao de issues',
          description:
            'Escolha entre o motor rapido por ID/palavras-chave ou com embeddings semanticos locais.',
          fields: [
            {
              id: 'matchingMode',
              type: 'select',
              label: 'Modo de matching local',
              description:
                'O modo semantico usa modelo ONNX multilingue local para identificar issues sem palavras iguais.',
              defaultValue: 'fast',
              options: [
                {
                  label: 'Rapido (ID explicito + BM25 + Historico)',
                  value: 'fast',
                },
                {
                  label: 'Semantico (BM25 + Embeddings ONNX locais)',
                  value: 'semantic',
                },
              ],
            },
          ],
        },
      ],
    },
  ]
}

function readConfigFromSettings(values: AddonSettingsValues): AutoSuggestConfig {
  const enabled =
    typeof values.enabled === 'boolean'
      ? values.enabled
      : DEFAULT_AUTO_SUGGEST_CONFIG.enabled

  const lookbackDays =
    typeof values.lookbackDays === 'number' && values.lookbackDays >= 0
      ? Math.min(7, Math.floor(values.lookbackDays))
      : DEFAULT_AUTO_SUGGEST_CONFIG.lookbackDays

  const matchingMode: MatchingMode =
    values.matchingMode === 'semantic' ? 'semantic' : 'fast'

  return {
    enabled,
    minBlockSeconds: DEFAULT_AUTO_SUGGEST_CONFIG.minBlockSeconds,
    maxGapSeconds: DEFAULT_AUTO_SUGGEST_CONFIG.maxGapSeconds,
    minConfidenceScore: DEFAULT_AUTO_SUGGEST_CONFIG.minConfidenceScore,
    lookbackDays,
    matchingMode,
  }
}

export class IssueTrackerAddon implements IAddon {
  private cleanups: Array<() => void> = []
  private activeContext: AddonContext | null = null
  private storageRepo: MemoryStorageRepository | null = null
  private engine: IssueTrackerEngine | null = null
  private semanticScorer: ISemanticScorer = new NullSemanticScorer()
  private config: AutoSuggestConfig = DEFAULT_AUTO_SUGGEST_CONFIG
  private activeWorkspaceId: string | null = null
  private readonly runningWorkspaces = new Set<string>()

  async activate(context: AddonContext): Promise<void> {
    this.activeContext = context
    this.storageRepo = new MemoryStorageRepository(context.host.storage)
    this.engine = new IssueTrackerEngine(
      context,
      this.storageRepo,
      this.semanticScorer,
    )

    context.contributions.settings.register(buildSettingsSchema(), {
      onApply: async (applyContext) => {
        const nextConfig = readConfigFromSettings(applyContext.values)

        if (nextConfig.matchingMode !== this.config.matchingMode) {
          this.semanticScorer =
            nextConfig.matchingMode === 'semantic'
              ? new OnnxSemanticScorer()
              : new NullSemanticScorer()

          if (this.storageRepo !== null) {
            this.engine = new IssueTrackerEngine(
              context,
              this.storageRepo,
              this.semanticScorer,
            )
          }
        }

        this.config = nextConfig

        if (
          applyContext.scope.kind === 'workspace' &&
          applyContext.scope.workspaceId !== undefined
        ) {
          await this.triggerForWorkspace(applyContext.scope.workspaceId)
        }

        return Either.success()
      },
      operationalActionHandlers: {
        [RUN_NOW_COMMAND_ID]: async (request) => {
          if (
            request.scope.kind === 'workspace' &&
            request.scope.workspaceId !== undefined
          ) {
            await this.triggerForWorkspace(request.scope.workspaceId)

            return Either.success()
          }

          await this.triggerAllWorkspaces()

          return Either.success()
        },
      },
    })

    context.contributions.commands.register(RUN_NOW_COMMAND_ID, async (target) => {
      if (typeof target === 'string' && target.length > 0) {
        const summary = await this.triggerForWorkspace(target)

        return { summaries: [summary] }
      }

      const summaries = await this.triggerAllWorkspaces()

      return { summaries }
    })

    context.contributions.commands.register(
      CLEAR_DISMISSED_COMMAND_ID,
      async (target) => {
        if (this.storageRepo === null || this.activeContext === null) {
          return { cleared: 0, summaries: [] }
        }

        if (typeof target === 'string' && target.length > 0) {
          await this.storageRepo.clearDismissed(target)
          const summary = await this.triggerForWorkspace(target)

          return { cleared: 1, summaries: [summary] }
        }

        const workspacesResult = await this.activeContext.core.workspaces.list()

        if (workspacesResult.isFailure()) {
          return { cleared: 0, summaries: [] }
        }

        for (const workspace of workspacesResult.success) {
          await this.storageRepo.clearDismissed(workspace.id)
        }

        const summaries = await this.triggerAllWorkspaces()

        return { cleared: workspacesResult.success.length, summaries }
      },
    )

    const unsubTimerStop = context.host.events.on(
      'timer:stop',
      async (payload) => {
        if (payload?.workspaceId) {
          this.activeWorkspaceId = payload.workspaceId
          await this.triggerForWorkspace(payload.workspaceId)
          return
        }

        await this.triggerActiveOrSingleWorkspace()
      },
    )

    const unsubIdle = context.host.events.on('system:idle', async () => {
      await this.triggerActiveOrSingleWorkspace()
    })

    const unsubActive = context.host.events.on('system:active', async () => {
      await this.triggerActiveOrSingleWorkspace()
    })

    const unsubWorkspace = context.host.events.on(
      'workspace:changed',
      async (payload) => {
        if (payload?.currentWorkspaceId) {
          this.activeWorkspaceId = payload.currentWorkspaceId
          await this.triggerForWorkspace(payload.currentWorkspaceId)
          return
        }

        await this.triggerActiveOrSingleWorkspace()
      },
    )

    this.cleanups.push(
      unsubTimerStop,
      unsubIdle,
      unsubActive,
      unsubWorkspace,
      () => context.contributions.commands.unregister(RUN_NOW_COMMAND_ID),
      () => context.contributions.commands.unregister(CLEAR_DISMISSED_COMMAND_ID),
    )

    await this.triggerActiveOrSingleWorkspace()
  }

  async deactivate(): Promise<void> {
    for (const cleanup of this.cleanups) {
      cleanup()
    }

    this.cleanups = []
    this.runningWorkspaces.clear()
    this.activeWorkspaceId = null
    this.engine = null
    this.activeContext = null
  }

  private async triggerActiveOrSingleWorkspace(): Promise<
    Array<IssueTrackerRunSummary | { workspaceId: string; error: string }>
  > {
    if (this.activeContext === null) {
      return [{ workspaceId: 'none', error: 'NO_ACTIVE_CONTEXT' }]
    }

    if (this.activeWorkspaceId !== null) {
      return [await this.triggerForWorkspace(this.activeWorkspaceId)]
    }

    const workspacesResult = await this.activeContext.core.workspaces.list()

    if (workspacesResult.isFailure()) {
      return [{ workspaceId: 'list', error: workspacesResult.failure.messageKey }]
    }

    if (workspacesResult.success.length !== 1) {
      return []
    }

    for (const workspace of workspacesResult.success) {
      this.activeWorkspaceId = workspace.id
      return [await this.triggerForWorkspace(workspace.id)]
    }

    return []
  }

  async triggerAllWorkspaces(): Promise<
    Array<IssueTrackerRunSummary | { workspaceId: string; error: string }>
  > {
    if (this.activeContext === null) {
      return [{ workspaceId: 'none', error: 'NO_ACTIVE_CONTEXT' }]
    }

    const workspacesResult = await this.activeContext.core.workspaces.list()

    if (workspacesResult.isFailure()) {
      return [{ workspaceId: 'list', error: workspacesResult.failure.messageKey }]
    }

    const results: Array<
      IssueTrackerRunSummary | { workspaceId: string; error: string }
    > = []

    for (const workspace of workspacesResult.success) {
      const summary = await this.triggerForWorkspace(workspace.id)
      results.push(summary)
    }

    return results
  }

  private async triggerForWorkspace(
    workspaceId: string,
  ): Promise<IssueTrackerRunSummary | { workspaceId: string; error: string }> {
    if (this.engine === null || this.runningWorkspaces.has(workspaceId)) {
      return { workspaceId, error: 'ALREADY_RUNNING_OR_NO_ENGINE' }
    }

    this.runningWorkspaces.add(workspaceId)
    let result

    try {
      result = await this.engine.runForLookbackDays(workspaceId, this.config)
    } finally {
      this.runningWorkspaces.delete(workspaceId)
    }

    if (result.isFailure()) {
      return { workspaceId, error: result.failure.messageKey }
    }

    return result.success
  }
}

export default new IssueTrackerAddon()
