import type { CoreTask } from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import { LocalTaskMatcher } from '../domain/local-task-matcher'
import { NullSemanticScorer } from '../domain/semantic-scorer'
import {
  createEmptyMemoryState,
  DEFAULT_AUTO_SUGGEST_CONFIG,
  type WorkSessionBlock,
} from '../domain/types'
import { OnnxSemanticScorer } from './onnx-semantic-scorer'

function makeTask(taskId: string, title: string, projectName: string): CoreTask {
  return {
    workspaceId: 'ws-sample-1',
    connectionInstanceId: 'conn-1',
    dataSourceId: 'tracker',
    taskId,
    title,
    projectName,
    status: { id: '1', name: 'In Progress' },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
  }
}

describe('Algorithm 1 (BM25) vs Algorithm 2 (ONNX Multilingual Embeddings)', () => {
  it('resolves semantic Portuguese intent without shared keywords where BM25 fails', async () => {
    const tasks: CoreTask[] = [
      makeTask('2001', 'Calculo imposto estadual nota eletronica', 'Faturamento'),
      makeTask('2002', 'Listagem aprovacao compras fornecedores', 'Suprimentos'),
      makeTask('2003', 'Correcao sessao token expirado', 'Autenticacao'),
    ]

    const ambiguousBlock: WorkSessionBlock = {
      blockKey: 'ws-sample-1:2026-12-17:1000',
      startedAtMs: 1000,
      endedAtMs: 2000,
      startedAt: '2026-12-17T10:00:00.000Z',
      endedAt: '2026-12-17T10:30:00.000Z',
      durationSeconds: 1800,
      events: [],
      explicitTaskIds: [],
      contextKeys: ['addon:window-watcher'],
      combinedText: 'Reajuste aliquota tributaria documento XML venda',
    }

    const memory = createEmptyMemoryState()
    const bm25Only = new LocalTaskMatcher(tasks, new NullSemanticScorer())
    const bm25Result = await bm25Only.matchBlock(
      ambiguousBlock,
      memory,
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )

    const onnxScorer = new OnnxSemanticScorer()
    const warmStart = performance.now()
    await onnxScorer.warmTasks(tasks)
    const warmMs = performance.now() - warmStart

    const withOnnx = new LocalTaskMatcher(tasks, onnxScorer)
    const inferStart = performance.now()
    const onnxResult = await withOnnx.matchBlock(
      ambiguousBlock,
      memory,
      null,
      DEFAULT_AUTO_SUGGEST_CONFIG,
    )
    const inferMs = performance.now() - inferStart

    console.info('[A/B Benchmark Semantic Case]', {
      bm25MatchedTask: bm25Result?.task.taskId ?? null,
      onnxMatchedTask: onnxResult?.task.taskId ?? null,
      onnxReason: onnxResult?.reason ?? null,
      onnxScore: onnxResult ? Number(onnxResult.score.toFixed(3)) : null,
      warmMs: Number(warmMs.toFixed(2)),
      inferMs: Number(inferMs.toFixed(2)),
    })

    expect(bm25Result).toBeNull()
    expect(onnxResult).not.toBeNull()
    expect(onnxResult?.task.taskId).toBe('2001')
    expect(onnxResult?.reason).toBe('semantic_embedding')
  }, 120000)
})
