import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Prisma, type PrismaClient } from '@prisma/client'
import { checkoutReceiptDTO, type CheckoutCreateInput } from '../../contracts/v1/schema'
import { decimalToMinor } from '../../shared/money/money'
import { DomainError } from '../../shared/http/errors'
import { assertQuoteCurrentInTransaction } from './quote.service'
import { DeliveryLookupService, deliveryLookup } from '../nova-poshta/delivery-lookup.service'

type Tx = Prisma.TransactionClient
type CheckoutHooks = { afterStockWrite?: () => Promise<void> }
const budget = {
  maxWait: 2000,
  timeout: 5000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
}

function moneyText(minor: number | bigint) {
  const value = BigInt(minor)
  return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`
}

function requestHash(input: CheckoutCreateInput) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.quoteId,
        input.contact.firstName,
        input.contact.lastName,
        input.contact.phone,
        input.contact.email?.trim().toLowerCase() ?? '',
        input.delivery.method,
        input.delivery.cityRef,
        input.delivery.warehouseRef,
        input.paymentMethod,
        input.comment ?? '',
      ]),
    )
    .digest('hex')
}

function orderNumber() {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '')
  return `CF-${day}-${randomBytes(10).toString('hex').toUpperCase()}`
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const topCode = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  if ('meta' in error && error.meta && typeof error.meta === 'object' && 'code' in error.meta)
    if (typeof error.meta.code === 'string' && topCode === 'P2010') return error.meta.code
  if (topCode) return topCode
  if ('cause' in error) return errorCode(error.cause)
  return undefined
}

function isOrderNumberCollision(error: unknown) {
  if (errorCode(error) !== 'P2002' || !error || typeof error !== 'object' || !('meta' in error))
    return false
  return JSON.stringify(error.meta).includes('orderNumber')
}

function isRetryable(error: unknown) {
  return ['P2034', '40001', '40P01'].includes(errorCode(error) ?? '')
}

function isLockTimeout(error: unknown): boolean {
  if (errorCode(error) === '55P03') return true
  if (!error || typeof error !== 'object') return false
  if ('message' in error && typeof error.message === 'string')
    if (/55P03|lock timeout/i.test(error.message)) return true
  if ('meta' in error && error.meta && typeof error.meta === 'object')
    if (/55P03|lock timeout/i.test(JSON.stringify(error.meta))) return true
  return 'cause' in error && isLockTimeout(error.cause)
}

async function receipt(tx: Tx, orderId: string) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { orderBy: { id: 'asc' } }, shippingAddress: true },
  })
  const shipping = order.shippingAddress
  if (!shipping) throw new DomainError(500, 'RECEIPT_UNAVAILABLE', 'Order receipt unavailable')
  return checkoutReceiptDTO.parse({
    orderId: order.id,
    orderNumber: order.orderNumber,
    currency: order.currency,
    subtotalMinor: decimalToMinor(order.subtotalAmount),
    discountMinor: decimalToMinor(order.discountAmount),
    shippingMinor: decimalToMinor(order.shippingAmount),
    totalMinor: decimalToMinor(order.totalAmount),
    items: order.items.map((item) => ({
      productId: item.sourceProductId,
      productName: item.productName,
      productSlug: item.productSlug,
      sku: item.sku,
      quantity: item.quantity,
      unitPriceMinor: decimalToMinor(item.unitPrice),
      lineTotalMinor: Number(item.lineTotalMinor),
      currency: item.currency,
    })),
    delivery: {
      method: shipping.deliveryMethod,
      cityRef: shipping.cityRef,
      warehouseRef: shipping.warehouseRef,
      cityLabel: shipping.city,
      warehouseLabel: shipping.addressLine1,
    },
    deliveryChargeMode: shipping.deliveryChargeMode,
    carrierEstimateMinor: null,
    paymentMethod: 'cash_on_delivery',
    placedAt: order.placedAt.toISOString(),
  })
}

export class CheckoutService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly hooks: CheckoutHooks = {},
    private readonly delivery: DeliveryLookupService = deliveryLookup,
  ) {}

  async findRequest(userId: string, key: string) {
    const prior = await this.prisma.checkoutRequest.findUnique({
      where: { userId_key: { userId, key } },
    })
    if (!prior)
      throw new DomainError(404, 'CHECKOUT_REQUEST_NOT_FOUND', 'Checkout request not found')
    return this.prisma.$transaction((tx) => receipt(tx, prior.orderId), budget)
  }

  async create(userId: string, sessionEmail: string, input: CheckoutCreateInput, key: string) {
    const email = (input.contact.email ?? sessionEmail).trim().toLowerCase()
    const hash = requestHash(input)
    const priorRequest = await this.prisma.checkoutRequest.findUnique({
      where: { userId_key: { userId, key } },
    })
    if (priorRequest) {
      if (priorRequest.canonicalRequestHash !== hash)
        throw new DomainError(409, 'IDEMPOTENCY_CONFLICT', 'Key was used for another request')
      return {
        receipt: await this.prisma.$transaction((tx) => receipt(tx, priorRequest.orderId), budget),
        replayed: true,
      }
    }
    // The provider lookup is outside the locked checkout transaction.
    await this.delivery.validate(input.delivery)
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`
          const carts = await tx.$queryRaw<{ id: string; revision: number }[]>`
            SELECT "id", "revision" FROM "carts" WHERE "userId" = ${userId}::uuid FOR UPDATE
          `
          const cart = carts[0]
          if (!cart) throw new DomainError(409, 'EMPTY_CART', 'Cart is empty')
          const prior = await tx.checkoutRequest.findUnique({
            where: { userId_key: { userId, key } },
          })
          if (prior) {
            if (prior.canonicalRequestHash !== hash)
              throw new DomainError(409, 'IDEMPOTENCY_CONFLICT', 'Key was used for another request')
            return { receipt: await receipt(tx, prior.orderId), replayed: true }
          }

          const cartItems = await tx.cartItem.findMany({
            where: { userId },
            select: { id: true, productId: true },
            orderBy: [{ productId: 'asc' }, { id: 'asc' }],
          })
          const ids = [...new Set(cartItems.map((item) => item.productId))].sort()
          for (const id of ids) {
            const locked = await tx.$queryRaw<{ id: string }[]>`
              SELECT "id" FROM "products" WHERE "id" = ${id}::uuid FOR UPDATE
            `
            if (!locked[0]) throw new DomainError(409, 'QUOTE_CHANGED', 'Product changed')
          }
          const current = await assertQuoteCurrentInTransaction(tx, userId, input.quoteId)
          if (
            current.delivery.method !== input.delivery.method ||
            current.delivery.cityRef !== input.delivery.cityRef ||
            current.delivery.warehouseRef !== input.delivery.warehouseRef
          )
            throw new DomainError(409, 'DELIVERY_CHANGED', 'Delivery changed; request a new quote')
          const products = await tx.product.findMany({
            where: { id: { in: ids } },
            include: { coffeeDetails: true },
          })
          const byId = new Map(products.map((product) => [product.id, product]))
          const balances = new Map<string, number>()
          for (const line of current.lines) {
            const updated = await tx.product.updateMany({
              where: {
                id: line.productId,
                isActive: true,
                currency: 'UAH',
                stockQuantity: { gte: line.quantity },
              },
              data: {
                stockQuantity: { decrement: line.quantity },
                revision: { increment: 1 },
              },
            })
            if (updated.count !== 1) throw new DomainError(409, 'OUT_OF_STOCK', 'Not enough stock')
            const remaining = await tx.product.findUniqueOrThrow({
              where: { id: line.productId },
              select: { stockQuantity: true },
            })
            balances.set(line.productId, remaining.stockQuantity)
          }
          await this.hooks.afterStockWrite?.()
          const order = await tx.order.create({
            data: {
              userId,
              orderNumber: orderNumber(),
              status: 'Pending',
              inventoryState: 'Reserved',
              email,
              phone: input.contact.phone,
              notes: input.comment ?? null,
              subtotalAmount: moneyText(current.quote.subtotalMinor),
              discountAmount: moneyText(current.quote.discountMinor),
              shippingAmount: moneyText(current.quote.shippingMinor),
              totalAmount: moneyText(current.quote.totalMinor),
              currency: 'UAH',
              items: {
                create: current.lines.map((line) => {
                  const product = byId.get(line.productId)
                  if (!product) throw new DomainError(409, 'QUOTE_CHANGED', 'Product changed')
                  return {
                    product: { connect: { id: line.productId } },
                    sourceProductId: line.productId,
                    productName: line.productName,
                    productSlug: line.productSlug,
                    sku: line.sku,
                    weightGrams: product.coffeeDetails?.weightGrams ?? null,
                    currency: 'UAH',
                    lineTotalMinor: BigInt(line.lineTotalMinor),
                    discountMinor: 0n,
                    imageUrl: product.imageUrl,
                    category: product.category,
                    unitPrice: moneyText(line.unitPriceMinor),
                    discountPercent: '0.00',
                    quantity: line.quantity,
                  }
                }),
              },
              shippingAddress: {
                create: {
                  firstName: input.contact.firstName,
                  lastName: input.contact.lastName,
                  phone: input.contact.phone,
                  country: 'UA',
                  city: current.delivery.cityLabel,
                  addressLine1: current.delivery.warehouseLabel,
                  addressLine2: null,
                  deliveryMethod: current.delivery.method,
                  cityRef: current.delivery.cityRef,
                  warehouseRef: current.delivery.warehouseRef,
                  deliveryChargeMode: 'recipient_pays_carrier',
                },
              },
              payment: {
                create: {
                  amount: moneyText(current.quote.totalMinor),
                  method: 'Cash',
                  status: 'Pending',
                },
              },
            },
          })
          for (const line of current.lines) {
            await tx.stockMovement.create({
              data: {
                productId: line.productId,
                orderId: order.id,
                actorId: userId,
                kind: 'Reserve',
                delta: -line.quantity,
                balanceAfter: balances.get(line.productId)!,
                movementKey: `reserve:${order.id}:${line.productId}`,
              },
            })
          }
          await tx.orderEvent.create({
            data: {
              orderId: order.id,
              actorId: userId,
              action: 'created',
              fromStatus: null,
              toStatus: 'Pending',
              operationId: randomUUID(),
              actionHash: hash,
            },
          })
          await tx.checkoutRequest.create({
            data: { userId, key, canonicalRequestHash: hash, orderId: order.id },
          })
          await tx.cartItem.deleteMany({
            where: { userId, id: { in: cartItems.map((item) => item.id) } },
          })
          await tx.cart.update({ where: { id: cart.id }, data: { revision: { increment: 1 } } })
          return { receipt: await receipt(tx, order.id), replayed: false }
        }, budget)
      } catch (error) {
        if ((isRetryable(error) || isOrderNumberCollision(error)) && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 35)))
          continue
        }
        if (isLockTimeout(error) || ['P2010', 'P2028'].includes(errorCode(error) ?? ''))
          throw new DomainError(503, 'CHECKOUT_BUSY', 'Checkout is busy; retry the same key')
        throw error
      }
    }
    throw new DomainError(503, 'CHECKOUT_BUSY', 'Checkout is busy; retry the same key')
  }
}
