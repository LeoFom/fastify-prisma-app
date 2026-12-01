import { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../../config/prisma'
import { productInclude, type ProductRecord } from '../../contracts/v1/mappers'

export type CoffeeWrite =
  | { action: 'none' }
  | { action: 'delete' }
  | { action: 'create'; data: Prisma.CoffeeDetailsCreateWithoutProductInput }
  | { action: 'update'; data: Prisma.CoffeeDetailsUpdateInput }

export type ProductWritePlan = {
  product: Prisma.ProductUpdateManyMutationInput
  coffee: CoffeeWrite
}

export type PatchResult =
  { kind: 'missing' } | { kind: 'conflict' } | { kind: 'updated'; product: ProductRecord }

export class ProductWriteRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async skuExists(sku: string, excludeId?: string): Promise<boolean> {
    return (
      (await this.db.product.count({
        where: { sku, ...(excludeId ? { id: { not: excludeId } } : {}) },
      })) > 0
    )
  }

  async slugExists(slug: string): Promise<boolean> {
    return (await this.db.product.count({ where: { slug } })) > 0
  }

  async create(data: Prisma.ProductCreateInput): Promise<ProductRecord> {
    return this.db.$transaction(async (tx) => {
      const created = await tx.product.create({ data })
      await tx.stockMovement.create({
        data: {
          productId: created.id,
          kind: 'Baseline',
          delta: created.stockQuantity,
          balanceAfter: created.stockQuantity,
          movementKey: `baseline:${created.id}`,
          reason: 'Product opening balance',
        },
      })
      return tx.product.findUniqueOrThrow({ where: { id: created.id }, include: productInclude })
    })
  }

  async patch(
    id: string,
    expectedRevision: number,
    prepare: (current: ProductRecord) => ProductWritePlan,
  ): Promise<PatchResult> {
    return this.db.$transaction(async (tx) => {
      const current = await tx.product.findUnique({ where: { id }, include: productInclude })
      if (!current) return { kind: 'missing' }
      if (current.revision !== expectedRevision) return { kind: 'conflict' }
      const plan = prepare(current)
      const changed = await tx.product.updateMany({
        where: { id, revision: expectedRevision },
        data: { ...plan.product, revision: { increment: 1 } },
      })
      if (changed.count !== 1) return { kind: 'conflict' }
      if (plan.coffee.action === 'delete') {
        await tx.coffeeDetails.delete({ where: { productId: id } })
      } else if (plan.coffee.action === 'create') {
        await tx.coffeeDetails.create({
          data: { ...plan.coffee.data, product: { connect: { id } } },
        })
      } else if (plan.coffee.action === 'update') {
        await tx.coffeeDetails.update({ where: { productId: id }, data: plan.coffee.data })
      }
      const product = await tx.product.findUniqueOrThrow({ where: { id }, include: productInclude })
      return { kind: 'updated', product }
    })
  }
}
