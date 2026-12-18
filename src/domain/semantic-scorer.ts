import type { CoreTask } from '@rastrokit/sdk'

export interface SemanticScoreResult {
  readonly taskId: string
  readonly similarity: number
}

export interface ISemanticScorer {
  warmTasks(tasks: readonly CoreTask[]): Promise<void>
  scoreText(
    text: string,
    tasks: readonly CoreTask[],
  ): Promise<readonly SemanticScoreResult[]>
}

export class NullSemanticScorer implements ISemanticScorer {
  async warmTasks(): Promise<void> {
    return
  }

  async scoreText(): Promise<readonly SemanticScoreResult[]> {
    return []
  }
}
