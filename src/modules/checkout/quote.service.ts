import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { DomainError } from '../../shared/http/errors'
import { decimalToMinor, lineTotalMinor, sumMinor } from '../../shared/money/money'
import {
  quoteDeliveryDTO,
  quoteDTO,
  quoteLineDTO,
  type QuoteDTO,
  type QuoteRequest,
} from '../../contracts/v1/schema'

type Tx = Prisma.TransactionClient
type CartRow = Prisma.CartItemGetPayload<{ include: { product: true } }>
const chargeMode = 'recipient_pays_carrier' as const
const quoteTtlMs = 10 * 60 * 1000

// C5 replaces this fixture adapter with validated live Nova Poshta lookups.
function testDelivery(input: QuoteRequest['delivery']) {
  if (process.env.NODE_ENV !== 'test')
    throw new DomainError(503, 'DELIVERY_UNAVAILABLE', 'Delivery validation is unavailable')
  if (input.cityRef !== 'synthetic-city' || input.warehouseRef !== 'synthetic-warehouse')
    throw new DomainError(400, 'INVALID_DELIVERY_REF', 'Unknown test delivery reference')
  return quoteDeliveryDTO.parse({
    ...input,
    cityLabel: 'Synthetic city',
    warehouseLabel: 'Synthetic warehouse',
  })
}

function pricedLines(rows: CartRow[]): QuoteDTO['items'] {
  if (rows.length === 0) throw new DomainError(409, 'EMPTY_CART', 'Cart is empty')
  if (rows.length > 50) throw new DomainError(422, 'CART_TOO_LARGE', 'Cart has too many items')
  return rows.map((row) => {
    const product = row.product
    if (!product.isActive || product.currency !== 'UAH')
      throw new DomainError(409, 'PRODUCT_UNAVAILABLE', 'Cart contains an unavailable product')
    if (row.quantity < 1 || row.quantity > 99)
      throw new DomainError(422, 'INVALID_QUANTITY', 'Cart quantity is invalid')
    if (row.quantity > product.stockQuantity)
      throw new DomainError(409, 'OUT_OF_STOCK', 'Not enough stock')
    try {
      const unitPriceMinor = decimalToMinor(product.price)
      return quoteLineDTO.parse({
        productId: product.id,
        productName: product.name,
        productSlug: product.slug,
        sku: product.sku,
        quantity: row.quantity,
        unitPriceMinor,
        lineTotalMinor: lineTotalMinor(unitPriceMinor, row.quantity),
        currency: 'UAH',
      })
    } catch (error) {
      if (error instanceof RangeError)
        throw new DomainError(422, 'AMOUNT_TOO_LARGE', 'Cart amount exceeds supported range')
      throw error
    }
  })
}

function fingerprint(lines: QuoteDTO['items'], delivery: QuoteDTO['delivery']) {
  const canonical = {
    version: 1,
    currency: 'UAH',
    discountRule: 'none',
    chargeMode,
    delivery: {
      method: delivery.method,
      cityRef: delivery.cityRef,
      warehouseRef: delivery.warehouseRef,
    },
    items: lines
      .map(({ productId, quantity, unitPriceMinor, currency }) => ({
        productId,
        quantity,
        unitPriceMinor,
        currency,
      }))
      .sort((a, b) => a.productId.localeCompare(b.productId)),
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

async function lockedCart(tx: Tx, userId: string) {
  const rows = await tx.$queryRaw<{ id: string; revision: number }[]>`
    SELECT "id", "revision" FROM "carts" WHERE "userId" = ${userId}::uuid FOR UPDATE
  `
  if (!rows[0]) throw new DomainError(409, 'EMPTY_CART', 'Cart is empty')
  return rows[0]
}

async function cartRows(tx: Tx, userId: string) {
  return tx.cartItem.findMany({
    where: { userId },
    include: { product: true },
    orderBy: [{ productId: 'asc' }, { id: 'asc' }],
  })
}

export class QuoteService {
  constructor(private readonly prisma: PrismaClient) {}

  async create(userId: string, input: QuoteRequest): Promise<QuoteDTO> {
    const delivery = testDelivery(input.delivery) // No provider HTTP inside the DB transaction.
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`
        const cart = await lockedCart(tx, userId)
        if (cart.revision !== input.cartRevision)
          throw new DomainError(409, 'CART_CHANGED', 'Cart changed; request a new quote')
        const lines = pricedLines(await cartRows(tx, userId))
        let subtotalMinor: number
        try {
          subtotalMinor = sumMinor(lines.map((line) => line.lineTotalMinor))
        } catch {
          throw new DomainError(422, 'AMOUNT_TOO_LARGE', 'Cart amount exceeds supported range')
        }
        const expiresAt = new Date(Date.now() + quoteTtlMs)
        const row = await tx.checkoutQuote.create({
          data: {
            userId,
            cartId: cart.id,
            cartRevision: cart.revision,
            pricingFingerprint: fingerprint(lines, delivery),
            currency: 'UAH',
            subtotalMinor: BigInt(subtotalMinor),
            discountMinor: 0n,
            shippingMinor: 0n,
            totalMinor: BigInt(subtotalMinor),
            deliveryChargeMode: chargeMode,
            itemsSnapshot: lines as Prisma.InputJsonValue,
            deliverySnapshot: delivery as Prisma.InputJsonValue,
            expiresAt,
          },
        })
        return quoteDTO.parse({
          id: row.id,
          cartId: cart.id,
          cartRevision: cart.revision,
          currency: 'UAH',
          items: lines,
          delivery,
          subtotalMinor,
          discountMinor: 0,
          shippingMinor: 0,
          totalMinor: subtotalMinor,
          deliveryChargeMode: chargeMode,
          carrierEstimateMinor: null,
          expiresAt: row.expiresAt.toISOString(),
        })
      },
      { maxWait: 2000, timeout: 5000 },
    )
  }
}

// C3.3 calls this inside its own locked checkout transaction before any stock write.
export async function assertQuoteCurrentInTransaction(tx: Tx, userId: string, quoteId: string) {
  const cart = await lockedCart(tx, userId)
  const quote = await tx.checkoutQuote.findFirst({ where: { id: quoteId, userId } })
  if (!quote) throw new DomainError(404, 'QUOTE_NOT_FOUND', 'Quote not found')
  if (quote.expiresAt <= new Date())
    throw new DomainError(409, 'QUOTE_EXPIRED', 'Quote expired; request a new one')
  if (quote.cartId !== cart.id || quote.cartRevision !== cart.revision)
    throw new DomainError(409, 'CART_CHANGED', 'Cart changed; request a new quote')
  const delivery = quoteDeliveryDTO.parse(quote.deliverySnapshot)
  let lines: QuoteDTO['items']
  try {
    lines = pricedLines(await cartRows(tx, userId))
  } catch (error) {
    if (error instanceof DomainError && error.code === 'OUT_OF_STOCK') throw error
    throw new DomainError(409, 'QUOTE_CHANGED', 'Quote changed; request a new one')
  }
  if (fingerprint(lines, delivery) !== quote.pricingFingerprint)
    throw new DomainError(409, 'QUOTE_CHANGED', 'Quote changed; request a new one')
  let currentSubtotal: number
  try {
    currentSubtotal = sumMinor(lines.map((line) => line.lineTotalMinor))
  } catch {
    throw new DomainError(409, 'QUOTE_CHANGED', 'Quote changed; request a new one')
  }
  if (
    quote.currency !== 'UAH' ||
    quote.deliveryChargeMode !== chargeMode ||
    quote.subtotalMinor !== BigInt(currentSubtotal) ||
    quote.discountMinor !== 0n ||
    quote.shippingMinor !== 0n ||
    quote.totalMinor !== BigInt(currentSubtotal)
  )
    throw new DomainError(409, 'QUOTE_CHANGED', 'Quote changed; request a new one')
  return { cart, quote, lines, delivery }
}
