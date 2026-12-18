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
})
