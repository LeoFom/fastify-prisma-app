import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import {
  adminOrderListQuery,
  codReceiptsSummaryResponse,
  orderDetailResponse,
  orderListQuery,
  orderListResponse,
} from '../../contracts/v1/schema'
import { decimalToMinor } from '../../shared/money/money'
import { DomainError } from '../../shared/http/errors'
import {
  OrderQueryRepository,
  type OrderDetailRow,
  type OrderSummaryRow,
} from './order-query.repository'

type CustomerQuery = z.infer<typeof orderListQuery>
type AdminQuery = z.infer<typeof adminOrderListQuery>

function summary(row: OrderSummaryRow | OrderDetailRow) {
  const itemCount = '_count' in row ? row._count.items : row.items.length
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    revision: row.revision,
    currency: row.currency,
    totalMinor: decimalToMinor(row.totalAmount),
    itemCount,
    paymentStatus: row.payment?.status ?? null,
    placedAt: row.placedAt.toISOString(),
  }
}

function detail(row: OrderDetailRow) {
  return orderDetailResponse.parse({
    data: {
      ...summary(row),
      subtotalMinor: decimalToMinor(row.subtotalAmount),
      shippingMinor: decimalToMinor(row.shippingAmount),
      discountMinor: decimalToMinor(row.discountAmount),
      items: row.items.map((item) => ({
        id: item.id,
        productName: item.productName,
        productSlug: item.productSlug,
        sku: item.sku,
        weightGrams: item.weightGrams,
        quantity: item.quantity,
        unitPriceMinor: decimalToMinor(item.unitPrice),
        discountPercent: item.discountPercent.toFixed(2),
        currency: item.currency ?? row.currency,
      })),
      contact: { email: row.email, phone: row.phone },
      delivery: row.shippingAddress
        ? {
            firstName: row.shippingAddress.firstName,
            lastName: row.shippingAddress.lastName,
            phone: row.shippingAddress.phone,
            country: row.shippingAddress.country,
            city: row.shippingAddress.city,
            postalCode: row.shippingAddress.postalCode,
            addressLine1: row.shippingAddress.addressLine1,
            addressLine2: row.shippingAddress.addressLine2,
            method: row.shippingAddress.deliveryMethod,
            trackingNumber: row.shippingAddress.trackingNumber,
          }
        : null,
      payment: row.payment
        ? {
            method: row.payment.method,
            status: row.payment.status,
            amountMinor: decimalToMinor(row.payment.amount),
            paidAt: row.payment.paidAt?.toISOString() ?? null,
          }
        : null,
      events: row.events.map((event) => ({
        action: event.action,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        createdAt: event.createdAt.toISOString(),
      })),
    },
  })
}

function endExclusive(date: string) {
  const end = new Date(`${date}T00:00:00.000Z`)
  end.setUTCDate(end.getUTCDate() + 1)
  return end
}

export class OrderQueryService {
  constructor(private readonly repository = new OrderQueryRepository()) {}

  async codReceiptsSummary() {
    const result = await this.repository.codReceiptsSummary()
    return codReceiptsSummaryResponse.parse({
      data: {
        currency: 'UAH',
        count: result._count,
        totalMinor: (result._sum.amountMinor ?? 0n).toString(),
      },
    })
  }

  async listCustomer(userId: string, query: CustomerQuery) {
    return this.list({ userId }, query)
  }

  async listAdmin(query: AdminQuery) {
    const where: Prisma.OrderWhereInput = {
      ...(query.number ? { orderNumber: { contains: query.number, mode: 'insensitive' } } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.dateFrom || query.dateTo
        ? {
            placedAt: {
              ...(query.dateFrom ? { gte: new Date(`${query.dateFrom}T00:00:00.000Z`) } : {}),
              ...(query.dateTo ? { lt: endExclusive(query.dateTo) } : {}),
            },
          }
        : {}),
    }
    return this.list(where, query)
  }

  async getCustomer(id: string, userId: string) {
    const row = await this.repository.findOwned(id, userId)
    if (!row) throw new DomainError(404, 'ORDER_NOT_FOUND', 'Order not found')
    return detail(row)
  }

  async getAdmin(id: string) {
    const row = await this.repository.findAdmin(id)
    if (!row) throw new DomainError(404, 'ORDER_NOT_FOUND', 'Order not found')
    return detail(row)
  }

  private async list(where: Prisma.OrderWhereInput, query: CustomerQuery) {
    const [total, rows] = await this.repository.list(where, query.page, query.pageSize)
    return orderListResponse.parse({
      data: rows.map(summary),
      page: { number: query.page, size: query.pageSize, total },
    })
  }
}
