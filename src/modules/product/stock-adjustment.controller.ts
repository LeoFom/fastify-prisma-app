import type { FastifyReply, FastifyRequest } from 'fastify'
import {
  productIdParam,
  stockAdjustmentInput,
  stockAdjustmentResponse,
} from '../../contracts/v1/schema'
import { StockAdjustmentService } from './stock-adjustment.service'

export class StockAdjustmentController {
  constructor(private readonly service = new StockAdjustmentService()) {}

  apply = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = productIdParam.parse(request.params)
    const input = stockAdjustmentInput.parse(request.body)
    const movement = await this.service.apply(id, request.user.userId, input)
    return reply.send(
      stockAdjustmentResponse.parse({
        data: {
          id: movement.id,
          productId: movement.productId,
          delta: movement.delta,
          balanceAfter: movement.balanceAfter,
          reason: movement.reason,
          operationId: movement.manualOperationId,
          createdAt: movement.createdAt.toISOString(),
        },
      }),
    )
  }
}
