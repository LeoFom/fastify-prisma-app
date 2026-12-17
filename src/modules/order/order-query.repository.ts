import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../../config/prisma'

export const orderSummarySelect = {
  id: true,
  orderNumber: true,
  status: true,
  revision: true,
  currency: true,
  totalAmount: true,
  placedAt: true,
  payment: { select: { status: true } },
  _count: { select: { items: true } },
} as const satisfies Prisma.OrderSelect

export const orderDetailInclude = {
  items: true,
  shippingAddress: true,
  payment: true,
  events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} as const satisfies Prisma.OrderInclude

export type OrderSummaryRow = Prisma.OrderGetPayload<{ select: typeof orderSummarySelect }>
export type OrderDetailRow = Prisma.OrderGetPayload<{ include: typeof orderDetailInclude }>

export class OrderQueryRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async codReceiptsSummary() {
    return this.db.paymentEvent.aggregate({
      where: { currency: 'UAH' },
      _sum: { amountMinor: true },
      _count: true,
    })
  }

  async list(where: Prisma.OrderWhereInput, page: number, pageSize: number) {
    return this.db.$transaction([
      this.db.order.count({ where }),
      this.db.order.findMany({
        where,
        select: orderSummarySelect,
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ])
  }

  async findOwned(id: string, userId: string) {
    return this.db.order.findFirst({ where: { id, userId }, include: orderDetailInclude })
  }

  async findAdmin(id: string) {
    return this.db.order.findUnique({ where: { id }, include: orderDetailInclude })
  }
}
