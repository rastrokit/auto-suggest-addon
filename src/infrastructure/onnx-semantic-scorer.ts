import type {
  FeatureExtractionPipeline,
} from '@huggingface/transformers'
import type { CoreTask } from '@rastrokit/sdk'

import type {
  ISemanticScorer,
  SemanticScoreResult,
} from '../domain/semantic-scorer'

const DEFAULT_MODEL_ID = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2'

interface CachedTaskEmbedding {
  readonly versionKey: string
  readonly vector: Float32Array
}

function buildTaskText(task: CoreTask): string {
  const project = task.projectName !== undefined ? task.projectName : ''

  if (project.length > 0) {
    return `${project} ${task.title}`
  }

  return task.title
}

function cosineSimilarity(left: Float32Array, right: Float32Array): number {
  if (left.length !== right.length || left.length === 0) {
    return 0
  }

  let dot = 0
  let leftNorm = 0
  let rightNorm = 0

  for (let index = 0; index < left.length; index += 1) {
    const l = left[index]
    const r = right[index]
    dot += l * r
    leftNorm += l * l
    rightNorm += r * r
  }

  if (leftNorm === 0 || rightNorm === 0) {
    return 0
  }

  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))
}

export class OnnxSemanticScorer implements ISemanticScorer {
  private readonly modelId: string
  private readonly taskCache = new Map<string, CachedTaskEmbedding>()
  private extractorPromise: Promise<FeatureExtractionPipeline> | null = null

  constructor(modelId: string = DEFAULT_MODEL_ID) {
    this.modelId = modelId
  }

  async warmTasks(tasks: readonly CoreTask[]): Promise<void> {
    const extractor = await this.getExtractor()

    for (const task of tasks) {
      await this.getOrEmbedTask(extractor, task)
    }
  }

  async scoreText(
    text: string,
    tasks: readonly CoreTask[],
  ): Promise<readonly SemanticScoreResult[]> {
    const trimmed = text.trim()

    if (trimmed.length === 0 || tasks.length === 0) {
      return []
    }

    const extractor = await this.getExtractor()
    const queryVector = await this.embed(extractor, trimmed.slice(0, 512))
    const results: SemanticScoreResult[] = []

    for (const task of tasks) {
      const taskVector = await this.getOrEmbedTask(extractor, task)
      const similarity = cosineSimilarity(queryVector, taskVector)
      results.push({ taskId: task.taskId, similarity })
    }

    results.sort((left, right) => right.similarity - left.similarity)

    return results.slice(0, 10)
  }

  private async getOrEmbedTask(
    extractor: FeatureExtractionPipeline,
    task: CoreTask,
  ): Promise<Float32Array> {
    const versionKey = `${task.taskId}:${task.updatedAt}`
    const cached = this.taskCache.get(task.taskId)

    if (cached !== undefined && cached.versionKey === versionKey) {
      return cached.vector
    }

    const vector = await this.embed(extractor, buildTaskText(task))
    this.taskCache.set(task.taskId, { versionKey, vector })

    return vector
  }

  private async getExtractor(): Promise<FeatureExtractionPipeline> {
    if (this.extractorPromise === null) {
      const transformers = await import('@huggingface/transformers')
      this.extractorPromise = transformers.pipeline(
        'feature-extraction',
        this.modelId,
        { dtype: 'q8' },
      )
    }

    return this.extractorPromise
  }

  private async embed(
    extractor: FeatureExtractionPipeline,
    text: string,
  ): Promise<Float32Array> {
    const output = await extractor(text, {
      pooling: 'mean',
      normalize: true,
    })

    const nested = output.tolist()
    const firstRow = Array.isArray(nested) ? nested[0] : undefined

    if (Array.isArray(firstRow)) {
      return Float32Array.from(
        firstRow.map((value) => (typeof value === 'number' ? value : 0)),
      )
    }

    return new Float32Array(0)
  }
}
