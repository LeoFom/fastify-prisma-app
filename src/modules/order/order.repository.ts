import type { PrismaClient } from '@prisma/client'
import { serializeOrder } from './order.mapper'

const orderInclude = {
  items: true,
  shippingAddress: true,
  payment: true,
} as const

export class OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findManyByUserId(userId: string) {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      include: orderInclude,
      orderBy: { placedAt: 'desc' },
    })
    return orders.map(serializeOrder)
  }

  async findById(id: string) {
    return this.prisma.order.findUnique({ where: { id }, include: orderInclude })
  }
}
