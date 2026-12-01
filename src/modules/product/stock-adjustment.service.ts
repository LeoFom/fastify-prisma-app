import { createHash } from 'node:crypto'
import type { StockMovement } from '@prisma/client'
import type { StockAdjustmentInput } from '../../contracts/v1/schema'
import { DomainError } from '../../shared/http/errors'
import { isOperationCollision, StockAdjustmentRepository } from './stock-adjustment.repository'

function actionHash(productId: string, actorId: string, input: StockAdjustmentInput): string {
  return createHash('sha256')
    .update(JSON.stringify([productId, actorId, input.delta, input.reason]))
    .digest('hex')
}

export class StockAdjustmentService {
  constructor(private readonly repository = new StockAdjustmentRepository()) {}

  async apply(productId: string, actorId: string, input: StockAdjustmentInput) {
    const hash = actionHash(productId, actorId, input)
    let movement: StockMovement
    try {
      movement = await this.repository.apply({
        productId,
        actorId,
        delta: input.delta,
        reason: input.reason,
        operationId: input.operationId,
        actionHash: hash,
      })
    } catch (error) {
      if (
        !isOperationCollision(error) &&
        !(error instanceof DomainError && error.code === 'STOCK_CONFLICT')
      )
        throw error
      const prior = await this.repository.findOperation(input.operationId)
      if (!prior) throw error
      movement = prior
    }
    if (movement.actionHash !== hash)
      throw new DomainError(409, 'OPERATION_CONFLICT', 'Operation ID was used for another action')
    return movement
  }
}
