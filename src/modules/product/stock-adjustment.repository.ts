import { Prisma, PrismaClient, type StockMovement } from '@prisma/client'
import { prisma } from '../../config/prisma'
import { DomainError } from '../../shared/http/errors'

type Adjustment = {
  productId: string
  actorId: string
  delta: number
  reason: string
  operationId: string
  actionHash: string
}

export class StockAdjustmentRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async findOperation(operationId: string): Promise<StockMovement | null> {
    return this.db.stockMovement.findUnique({ where: { manualOperationId: operationId } })
  }

  async apply(input: Adjustment): Promise<StockMovement> {
    return this.db.$transaction(async (tx) => {
      const prior = await tx.stockMovement.findUnique({
        where: { manualOperationId: input.operationId },
      })
      if (prior) return prior

      const changed = await tx.product.updateMany({
        where: {
          id: input.productId,
          stockQuantity: {
            gte: Math.max(0, -input.delta),
            lte: 1_000_000 - Math.max(0, input.delta),
          },
        },
        data: { stockQuantity: { increment: input.delta }, revision: { increment: 1 } },
      })
      if (changed.count !== 1) {
        const exists = await tx.product.findUnique({
          where: { id: input.productId },
          select: { id: true },
        })
        if (!exists) throw new DomainError(404, 'NOT_FOUND', 'Product not found')
        throw new DomainError(409, 'STOCK_CONFLICT', 'Stock adjustment exceeds available range')
      }

      const product = await tx.product.findUniqueOrThrow({
        where: { id: input.productId },
        select: { stockQuantity: true },
      })
      return tx.stockMovement.create({
        data: {
          productId: input.productId,
          actorId: input.actorId,
          kind: 'ManualAdjustment',
          delta: input.delta,
          balanceAfter: product.stockQuantity,
          movementKey: `manual:${input.operationId}`,
          manualOperationId: input.operationId,
          actionHash: input.actionHash,
          reason: input.reason,
        },
      })
    })
  }
}

export function isOperationCollision(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}
