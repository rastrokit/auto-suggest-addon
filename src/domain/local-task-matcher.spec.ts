import type { CoreTask } from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { LocalTaskMatcher } from './local-task-matcher'
import { NullSemanticScorer } from './semantic-scorer'
import {
  createEmptyMemoryState,
  DEFAULT_AUTO_SUGGEST_CONFIG,
  type WorkSessionBlock,
} from './types'

function makeTask(
  taskId: string,
  title: string,
  projectName = 'Rastro',
): CoreTask {
  return {
    workspaceId: 'ws-1',
    connectionInstanceId: 'conn-1',
    dataSourceId: 'redmine',
    taskId,
    title,
    projectName,
    status: { id: '1', name: 'In Progress' },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
  }
}

function makeBlock(overrides: Partial<WorkSessionBlock>): WorkSessionBlock {
  return {
    blockKey: 'ws-1:2026-12-17:1:2',
    startedAtMs: 1000,
    endedAtMs: 2000,
    startedAt: '2026-12-17T09:00:00.000Z',
    endedAt: '2026-12-17T09:30:00.000Z',
    durationSeconds: 1800,
    events: [],
    explicitTaskIds: [],
    contextKeys: ['addon:git'],
    combinedText: '',
    ...overrides,
  }
}

describe('LocalTaskMatcher', () => {
  const tasks = [
    makeTask('81249', 'Corrigir autenticacao OAuth no login'),
    makeTask('81300', 'Refatorar exportacao CSV de relatorios'),
  ]

  it('matches explicit task ID with highest priority', async () => {
    const matcher = new LocalTaskMatcher(tasks, new NullSemanticScorer())
    const block = makeBlock({
      explicitTaskIds: ['81300'],
      combinedText: 'OAuth login',
    })

    const match = await matcher.matchBlock(
      block,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).not.toBeNull()
    expect(match?.task.taskId).toBe('81300')
    expect(match?.reason).toBe('explicit_id')
  })

  it('matches via BM25/fuzzy when no explicit ID is present', async () => {
    const matcher = new LocalTaskMatcher(tasks, new NullSemanticScorer())
    const block = makeBlock({
      combinedText: 'Ajustando validacao oauth login',
    })

    const match = await matcher.matchBlock(
      block,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).not.toBeNull()
    expect(match?.task.taskId).toBe('81249')
    expect(match?.reason).toBe('bm25_fuzzy')
  })

  it('uses learned associative memory for recurring contexts', async () => {
    const matcher = new LocalTaskMatcher(tasks, new NullSemanticScorer())
    const memory = {
      ...createEmptyMemoryState(),
      contextWeights: {
        'repo:metric': {
          '81300': 3,
        },
      },
    }

    const block = makeBlock({
      contextKeys: ['repo:metric'],
      combinedText: 'build pipeline',
    })

    const match = await matcher.matchBlock(
      block,
      memory,
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).not.toBeNull()
    expect(match?.task.taskId).toBe('81300')
    expect(match?.reason).toBe('learned_memory')
  })

  it('rejects pure entertainment/noise blocks before running BM25 fuzzy search', async () => {
    const matcher = new LocalTaskMatcher(
      [
        {
          ...makeTask(
            '80714',
            'API | FRIGOSOFT 2.0 | COLETOR | ROMANEIO DE COMPRA | RECURSO DE PESAGEM DUPLA',
          ),
          description:
            'Fluxo de captura de pesagem dupla no romaneio usando Google Chrome',
        },
        {
          ...makeTask(
            '81543',
            'PAINEL DE AGENDAMENTO | MENU HANGFIRE ILEGIVEL',
          ),
          description:
            'Falha de exibicao de pontos no Google Chrome ao abrir painel',
        },
      ],
      new NullSemanticScorer(),
    )

    const youtubeBlock = makeBlock({
      combinedText:
        'chrome — CHARLES FOI ROUBADO NA PESAGEM! - YouTube - Google Chrome chrome — PRIMEIRA DERROTA DENTRO DO UFC! - YouTube - Google Chrome',
    })

    const match = await matcher.matchBlock(
      youtubeBlock,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })

  it('still honors explicit task ID even when the title contains entertainment words', async () => {
    const matcher = new LocalTaskMatcher(tasks, new NullSemanticScorer())
    const anchored = makeBlock({
      explicitTaskIds: ['81249'],
      combinedText: 'YouTube demo #81249',
    })

    const match = await matcher.matchBlock(
      anchored,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).not.toBeNull()
    expect(match?.task.taskId).toBe('81249')
    expect(match?.reason).toBe('explicit_id')
  })

  it('does not trigger generic addon-level learned memory on an empty block', async () => {
    const matcher = new LocalTaskMatcher(tasks, new NullSemanticScorer())
    const memory = {
      ...createEmptyMemoryState(),
      contextWeights: {
        'addon:rastrokit-window-watcher': {
          '81300': 5,
        },
      },
    }
    const emptyBlock = makeBlock({
      contextKeys: ['addon:rastrokit-window-watcher'],
      combinedText: '   ',
    })

    const match = await matcher.matchBlock(
      emptyBlock,
      memory,
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })

  it('rejects description-only common-word OR matches without title/project overlap', async () => {
    const matcher = new LocalTaskMatcher(
      [
        {
          ...makeTask(
            '81073',
            'ERP V2 > CONTABILIDADE > CRIAR DASHBOARD DO MODULO',
            'DEMANDAS FISCAIS E CONTABEIS',
          ),
          description:
            'Hoje para bater dados somando linhas de mini-grafico e index da apuracao contabil com pedidos e leitura de carga.',
        },
        {
          ...makeTask(
            '76616',
            'ERP - SUPRIMENTOS - RECEBIMENTO - REGISTRO DE ENTREGAS',
            'ERP ADM',
          ),
          description:
            'Leitura de pedidos e carga por hora hoje no ambiente de entregas.',
        },
      ],
      new NullSemanticScorer(),
    )

    const block = makeBlock({
      combinedText:
        'Antigravity: aponte minhas horas hoje, bater a carga 5 comandos 11 leituras 14 pedidos index.ts',
    })

    const match = await matcher.matchBlock(
      block,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })

  it('does not prefix-match short 3-char tokens like min against mini-grafico', async () => {
    const matcher = new LocalTaskMatcher(
      [
        makeTask('81073', 'Mini-grafico contabil', 'FINANCEIRO'),
        makeTask('81074', 'Exportacao fiscal XML', 'FISCAL'),
        makeTask('81075', 'Conciliacao bancaria', 'FINANCEIRO'),
      ],
      new NullSemanticScorer(),
    )

    const block = makeBlock({
      combinedText: 'Reuniao rapida 15 min chrome',
    })

    const match = await matcher.matchBlock(
      block,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })

  it('ignores standalone numeric tokens in BM25 text when not explicit task IDs', async () => {
    const matcher = new LocalTaskMatcher(
      [
        {
          ...makeTask('81610', 'Calculadora tributaria fiscal', 'FISCAL'),
          description: 'Cenario com filiais 200, 210, 230 e status 403.',
        },
      ],
      new NullSemanticScorer(),
    )

    const block = makeBlock({
      combinedText: 'Capturado evento 200 210 230 403',
    })

    const match = await matcher.matchBlock(
      block,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })

  it('rejects broad single-term project/title collision boosted by common description words', async () => {
    const matcher = new LocalTaskMatcher(
      [
        {
          ...makeTask(
            '76616',
            'ERP - SUPRIMENTOS - RECEBIMENTO - REGISTRO DE ENTREGAS',
            'ERP ADM (OUTROS MODULOS E FINANCEIRO)',
          ),
          description:
            'Validar pedidos e leitura de dados no sistema de entregas e carga.',
        },
        makeTask('76617', 'ERP - FATURAMENTO - EMISSAO NF', 'ERP ADM (OUTROS MODULOS E FINANCEIRO)'),
        makeTask('76618', 'ERP - ESTOQUE - INVENTARIO', 'ERP ADM (OUTROS MODULOS E FINANCEIRO)'),
      ],
      new NullSemanticScorer(),
    )

    const block = makeBlock({
      combinedText:
        'Discutindo arquitetura do erp na reuniao com leitura de dados e pedidos gerais',
    })

    const match = await matcher.matchBlock(
      block,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })

  it('rejects projectName-only multi-word overlap when title has zero matched terms', async () => {
    const matcher = new LocalTaskMatcher(
      [
        makeTask(
          '81073',
          'CRIAR DASHBOARD DO MODULO',
          'DEMANDAS FISCAIS E CONTABEIS',
        ),
        makeTask(
          '81284',
          'CONTROLE PATRIMONIAL ADICIONAR IMAGEM',
          'DEMANDAS FISCAIS E CONTABEIS',
        ),
      ],
      new NullSemanticScorer(),
    )

    const block = makeBlock({
      combinedText: 'reuniao alinhamento demandas fiscais e contabeis',
    })

    const match = await matcher.matchBlock(
      block,
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })

  it('covers empty catalog, duplicate task IDs, memory filtering, semantic tie-breaker, continuity, and score threshold', async () => {
    const emptyMatcher = new LocalTaskMatcher([], new NullSemanticScorer())
    expect(
      await emptyMatcher.matchBlock(
        makeBlock({ explicitTaskIds: ['1'] }),
        createEmptyMemoryState(),
        null,
        DEFAULT_AUTO_SUGGEST_CONFIG,
      ),
    ).toBeNull()

    const duplicateTasks = [
      { ...makeTask('81249', 'Corrigir autenticacao OAuth no login'), description: 'fluxo oauth login token' },
      makeTask('81249', 'Duplicada'),
      { ...makeTask('81300', 'Exportar relatorio CSV'), description: 'exportar csv' },
    ]

    const semanticMock = {
      warmTasks: async () => undefined,
      scoreText: async () => [
        { taskId: 'missing', similarity: 0.9 },
        { taskId: '81300', similarity: 0.2 },
        { taskId: '81249', similarity: 0.4 },
      ],
    }

    const matcher = new LocalTaskMatcher(duplicateTasks, semanticMock)
    const memory = {
      ...createEmptyMemoryState(),
      contextWeights: {
        'repo:metric': { 'missing-id': 5, '81300': 0, '81249': 1 },
      },
    }

    // Semantic + continuity match on block without BM25 header hits
    const semanticMatch = await matcher.matchBlock(
      makeBlock({
        contextKeys: ['repo:metric', 'repo:unknown'],
        combinedText: 'sessao sem palavras do titulo',
      }),
      memory,
      '81249',
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )
    expect(semanticMatch?.task.taskId).toBe('81249')
    expect(semanticMatch?.reason).toBe('semantic_embedding')

    // Below threshold returns null
    const lowMatch = await matcher.matchBlock(
      makeBlock({ combinedText: 'texto neutro' }),
      createEmptyMemoryState(),
      null,
      { ...DEFAULT_AUTO_SUGGEST_CONFIG, minConfidenceScore: 99 },
    )
    expect(lowMatch).toBeNull()

    // Unknown explicit ID falls back gracefully, description tie-breaker fires for qualified header
    const descBoosted = await matcher.matchBlock(
      makeBlock({
        explicitTaskIds: ['999999'],
        combinedText: 'autenticacao oauth token',
      }),
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )
    expect(descBoosted?.task.taskId).toBe('81249')
  })

  it('rejects generic engineering keyword inflation on unrelated long-title tasks', async () => {
    const fillerTasks = Array.from({ length: 100 }, (_, index) =>
      makeTask(`900${index}`, `Rotina operacional modulo ${index}`, 'OPERACOES'),
    )
    const matcher = new LocalTaskMatcher(
      [
        makeTask(
          '79894',
          'ERP V2 > DFE > NF-E > EVENTOS - API BACK-END - EVENTO 212120 - MANIFESTAÇÃO SOBRE PEDIDO DE TRANSFERÊNCIA DE CRÉDITO DE CBS EM OPERAÇÕES DE SUCESSÃO',
          'FISCAL',
        ),
        makeTask('81249', 'Corrigir autenticacao OAuth', 'AUTH'),
        ...fillerTasks,
      ],
      new NullSemanticScorer(),
    )

    const repeatedWindows = Array.from(
      { length: 20 },
      () => 'Antigravity — rastro-api manifest.yaml 1 pedido release',
    ).join(' ')

    const match = await matcher.matchBlock(
      makeBlock({ combinedText: repeatedWindows }),
      createEmptyMemoryState(),
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    expect(match).toBeNull()
  })
})
