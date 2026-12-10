import type { Prisma, PrismaClient } from '@prisma/client'
import { DomainError } from '../../shared/http/errors'
import { decimalToMinor, productInclude, toProductDTO } from '../../contracts/v1/mappers'
import { cartDTO, type CartDTO } from '../../contracts/v1/schema'

type Tx = Prisma.TransactionClient

export class CartRevisionService {
  constructor(private readonly prisma: PrismaClient) {}

  private async lockedCart(tx: Tx, userId: string) {
    await tx.$executeRaw`
      INSERT INTO "carts" ("id", "userId", "revision", "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), ${userId}::uuid, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("userId") DO NOTHING
    `
    const rows = await tx.$queryRaw<{ id: string; revision: number }[]>`
      SELECT "id", "revision" FROM "carts" WHERE "userId" = ${userId}::uuid FOR UPDATE
    `
    const cart = rows[0]
    if (!cart) throw new DomainError(503, 'CART_UNAVAILABLE', 'Cart is unavailable')
    return cart
  }

  private async snapshot(tx: Tx, userId: string, cartId: string, revision: number) {
    const rows = await tx.cartItem.findMany({
      where: { userId },
      include: { product: { include: productInclude } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    const currency = rows[0]?.product.currency ?? 'UAH'
    if (rows.some((row) => row.product.currency !== currency))
      throw new DomainError(409, 'MIXED_CURRENCY', 'Cart contains multiple currencies')
    const items = rows.map((row) => ({
      id: row.id,
      productId: row.productId,
      quantity: row.quantity,
      unitPriceMinor: decimalToMinor(row.product.price),
      currency: row.product.currency,
      product: toProductDTO(row.product),
    }))
    const subtotal = items.reduce((sum, item) => sum + item.unitPriceMinor * item.quantity, 0)
    if (!Number.isSafeInteger(subtotal))
      throw new DomainError(409, 'AMOUNT_TOO_LARGE', 'Cart total exceeds supported range')
    return cartDTO.parse({ id: cartId, revision, currency, items, subtotalMinor: subtotal })
  }

  private transaction<T>(work: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`
        return work(tx)
      },
      { maxWait: 2000, timeout: 5000 },
    )
  }

  async get(userId: string): Promise<CartDTO> {
    return this.transaction(async (tx) => {
      const cart = await this.lockedCart(tx, userId)
      return this.snapshot(tx, userId, cart.id, cart.revision)
    })
  }

  private async mutate(
    userId: string,
    expectedRevision: number,
    change: (tx: Tx) => Promise<void>,
  ): Promise<CartDTO> {
    return this.transaction(async (tx) => {
      const cart = await this.lockedCart(tx, userId)
      if (cart.revision !== expectedRevision)
        throw new DomainError(
          409,
          'CART_REVISION_CONFLICT',
          'Cart changed; reload it before retrying',
        )
      await change(tx)
      const revised = await tx.cart.update({
        where: { id: cart.id },
        data: { revision: { increment: 1 } },
      })
      return this.snapshot(tx, userId, cart.id, revised.revision)
    })
  }

  async add(userId: string, productId: string, quantity: number, expectedRevision: number) {
    return this.mutate(userId, expectedRevision, async (tx) => {
      const product = await tx.product.findUnique({ where: { id: productId } })
      if (!product || !product.isActive)
        throw new DomainError(404, 'PRODUCT_NOT_FOUND', 'Product not found')
      if (product.currency !== 'UAH')
        throw new DomainError(409, 'UNSUPPORTED_CURRENCY', 'Only UAH products can be added')
      const existing = await tx.cartItem.findUnique({
        where: { userId_productId: { userId, productId } },
      })
      const nextQuantity = (existing?.quantity ?? 0) + quantity
      if (nextQuantity > product.stockQuantity)
        throw new DomainError(409, 'OUT_OF_STOCK', 'Not enough stock')
      await tx.cartItem.upsert({
        where: { userId_productId: { userId, productId } },
        create: {
          userId,
          productId,
          quantity,
          priceAtAdding: product.price,
          currency: product.currency,
        },
        update: {
          quantity: nextQuantity,
          priceAtAdding: product.price,
          currency: product.currency,
        },
      })
    })
  }

  async setQuantity(userId: string, itemId: string, quantity: number, expectedRevision: number) {
    return this.mutate(userId, expectedRevision, async (tx) => {
      const item = await tx.cartItem.findFirst({ where: { id: itemId, userId } })
      if (!item) throw new DomainError(404, 'CART_ITEM_NOT_FOUND', 'Cart item not found')
      const product = await tx.product.findUnique({ where: { id: item.productId } })
      if (!product || !product.isActive)
        throw new DomainError(409, 'PRODUCT_UNAVAILABLE', 'Product is unavailable')
      if (quantity > product.stockQuantity)
        throw new DomainError(409, 'OUT_OF_STOCK', 'Not enough stock')
      await tx.cartItem.update({
        where: { id: item.id },
        data: { quantity, priceAtAdding: product.price, currency: product.currency },
      })
    })
  }

  async remove(userId: string, itemId: string, expectedRevision: number) {
    return this.mutate(userId, expectedRevision, async (tx) => {
      const deleted = await tx.cartItem.deleteMany({ where: { id: itemId, userId } })
      if (deleted.count === 0)
        throw new DomainError(404, 'CART_ITEM_NOT_FOUND', 'Cart item not found')
    })
  }
}
