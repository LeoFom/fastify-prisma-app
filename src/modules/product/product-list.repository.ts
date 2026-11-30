import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../../config/prisma'
import { productInclude } from '../../contracts/v1/mappers'

export class ProductListRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async list(
    where: Prisma.ProductWhereInput,
    orderBy: Prisma.ProductOrderByWithRelationInput[],
    page: number,
    pageSize: number,
  ) {
    return this.db.$transaction([
      this.db.product.count({ where }),
      this.db.product.findMany({
        where,
        include: productInclude,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])
  }
}
