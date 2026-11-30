import type { Prisma } from '@prisma/client'
import { toProductDTO } from '../../contracts/v1/mappers'
import type { adminProductQuery, productQuery } from '../../contracts/v1/schema'
import type { z } from 'zod'
import { ProductListRepository } from './product-list.repository'

type PublicQuery = z.infer<typeof productQuery>
type AdminQuery = z.infer<typeof adminProductQuery>

export class ProductListService {
  constructor(private readonly repository = new ProductListRepository()) {}

  async list(query: PublicQuery | AdminQuery, admin = false) {
    const status = admin && 'status' in query ? query.status : 'active'
    const where: Prisma.ProductWhereInput = {
      ...(status === 'all' ? {} : { isActive: status === 'active' }),
      ...(query.category ? { category: query.category } : {}),
      ...(query.roast ? { coffeeDetails: { roast: query.roast } } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' as const } },
              { description: { contains: query.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    }
    const orderBy: Prisma.ProductOrderByWithRelationInput[] =
      query.sort === 'name'
        ? [{ name: 'asc' }, { id: 'asc' }]
        : query.sort === 'price_asc'
          ? [{ price: 'asc' }, { id: 'asc' }]
          : query.sort === 'price_desc'
            ? [{ price: 'desc' }, { id: 'desc' }]
            : query.sort === 'oldest'
              ? [{ createdAt: 'asc' }, { id: 'asc' }]
              : [{ createdAt: 'desc' }, { id: 'desc' }]
    const [total, rows] = await this.repository.list(where, orderBy, query.page, query.pageSize)
    return {
      data: rows.map(toProductDTO),
      page: { number: query.page, size: query.pageSize, total },
    }
  }
}
