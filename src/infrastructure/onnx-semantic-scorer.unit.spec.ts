import type { CoreTask } from '@rastrokit/sdk'
import { describe, expect, it, vi } from 'vitest'

import { NullSemanticScorer } from '../domain/semantic-scorer'
import { OnnxSemanticScorer } from './onnx-semantic-scorer'

vi.mock('@huggingface/transformers', () => ({
  pipeline: vi.fn(async () => async (text: string) => ({
    tolist: () => {
      if (text.includes('NOT_ARRAY')) {
        return 'scalar'
      }

      if (text.includes('BAD_OUTPUT')) {
        return ['not-an-array']
      }

      if (text.includes('ZERO_VEC')) {
        return [[0, 0, 0]]
      }

      if (text.includes('SHORT_VEC')) {
        return [[1, 0]]
      }

      if (text.includes('EMPTY_VEC')) {
        return [[]]
      }

      return [[1, 'nan-coerce', 0]]
    },
  })),
}))

function makeTask(taskId: string, title: string, projectName?: string): CoreTask {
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

describe('OnnxSemanticScorer unit edge cases & NullSemanticScorer', () => {
  it('handles NullSemanticScorer, empty queries, caching, and malformed embedding vectors', async () => {
    const nullScorer = new NullSemanticScorer()
    await nullScorer.warmTasks()
    expect(await nullScorer.scoreText()).toEqual([])

    const scorer = new OnnxSemanticScorer('mock-model')
    const tasks = [
      makeTask('1', 'Task normal', 'Proj'),
      makeTask('2', 'ZERO_VEC task'),
      makeTask('3', 'SHORT_VEC task'),
      makeTask('4', 'EMPTY_VEC task'),
      makeTask('5', 'BAD_OUTPUT task'),
      makeTask('6', 'NOT_ARRAY task'),
    ]

    expect(await scorer.scoreText('   ', tasks)).toEqual([])
    expect(await scorer.scoreText('valid', [])).toEqual([])

    const firstScores = await scorer.scoreText('valid query', tasks)
    expect(firstScores).toHaveLength(6)
    expect(firstScores.find((s) => s.taskId === '1')?.similarity).toBeCloseTo(1)
    expect(firstScores.find((s) => s.taskId === '2')?.similarity).toBe(0)
    expect(firstScores.find((s) => s.taskId === '3')?.similarity).toBe(0)
    expect(firstScores.find((s) => s.taskId === '4')?.similarity).toBe(0)
    expect(firstScores.find((s) => s.taskId === '5')?.similarity).toBe(0)

    // Second call exercises taskCache hit and ZERO_VEC query norm
    const zeroQuery = await scorer.scoreText('ZERO_VEC', tasks)
    expect(zeroQuery.every((s) => s.similarity === 0)).toBe(true)
  })
})
