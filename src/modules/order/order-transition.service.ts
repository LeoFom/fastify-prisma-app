import { createHash } from 'node:crypto'
import { Prisma, type PrismaClient } from '@prisma/client'
import type { z } from 'zod'
import { orderTransitionInput, orderTransitionResponse } from '../../contracts/v1/schema'
import { prisma } from '../../config/prisma'
import { DomainError } from '../../shared/http/errors'
import { decimalToMinor } from '../../shared/money/money'

type Input = z.infer<typeof orderTransitionInput>
type Tx = Prisma.TransactionClient
const budget = {
  maxWait: 2000,
  timeout: 5000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
}

function hashAction(orderId: string, actorId: string, input: Input) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        orderId,
        actorId,
        input.action,
        input.expectedRevision,
        input.reason ?? null,
        input.trackingNumber ?? null,
        input.amountMinor ?? null,
      ]),
    )
    .digest('hex')
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const topCode = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  if (
    topCode === 'P2010' &&
    'meta' in error &&
    error.meta &&
    typeof error.meta === 'object' &&
    'code' in error.meta &&
    typeof error.meta.code === 'string'
  )
    return error.meta.code
  if (topCode) return topCode
  if ('cause' in error) return errorCode(error.cause)
  return undefined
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

export class OrderTransitionService {
  constructor(private readonly db: PrismaClient = prisma) {}

  async apply(orderId: string, actorId: string, input: Input) {
    const actionHash = hashAction(orderId, actorId, input)
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "orders" WHERE "id" = ${orderId}::uuid FOR UPDATE
        `
        if (!locked[0]) throw new DomainError(404, 'ORDER_NOT_FOUND', 'Order not found')
        const prior = await tx.orderEvent.findUnique({ where: { operationId: input.operationId } })
        if (prior) {
          if (prior.actionHash !== actionHash)
            throw new DomainError(
              409,
              'OPERATION_CONFLICT',
              'Operation ID was used for another action',
            )
          return this.result(tx, orderId, prior.id, true)
        }
        const order = await tx.order.findUniqueOrThrow({
          where: { id: orderId },
          include: { items: true, shippingAddress: true },
        })
        if (order.revision !== input.expectedRevision)
          throw new DomainError(409, 'ORDER_CONFLICT', 'Order changed; reload before retrying')
        const target =
          input.action === 'accept' && order.status === 'Pending'
            ? 'Processing'
            : input.action === 'cancel' &&
                (order.status === 'Pending' || order.status === 'Processing')
              ? 'Cancelled'
              : input.action === 'ship' && order.status === 'Processing'
                ? 'Shipped'
                : input.action === 'deliver' && order.status === 'Shipped'
                  ? 'Delivered'
                  : input.action === 'confirmCodPayment' && order.status === 'Delivered'
                    ? 'Delivered'
                    : null
        if (!target) throw new DomainError(409, 'INVALID_TRANSITION', 'Action is not allowed')
        if (input.action === 'confirmCodPayment') {
          await this.confirmCodPayment(tx, orderId, actorId, actionHash, input, order)
        }
        if (
          input.action !== 'cancel' &&
          input.action !== 'confirmCodPayment' &&
          order.inventoryState !== (input.action === 'deliver' ? 'Committed' : 'Reserved')
        )
          throw new DomainError(409, 'INVALID_INVENTORY_STATE', 'Order inventory is not ready')
        if (input.action === 'ship') {
          const address = order.shippingAddress
          if (
            !address ||
            !['np_warehouse', 'np_postomat'].includes(address.deliveryMethod ?? '') ||
            !address.cityRef ||
            !address.warehouseRef
          )
            throw new DomainError(409, 'DELIVERY_INCOMPLETE', 'Verified delivery details required')
          await tx.shippingAddress.update({
            where: { orderId },
            data: { trackingNumber: input.trackingNumber },
          })
        }
        if (input.action === 'cancel' && order.inventoryState === 'Reserved')
          await this.release(tx, orderId, actorId, input.reason!, order.items)
        const inventoryState =
          input.action === 'cancel' && order.inventoryState === 'Reserved'
            ? 'Released'
            : input.action === 'ship'
              ? 'Committed'
              : order.inventoryState
        await tx.order.update({
          where: { id: orderId },
          data: { status: target, inventoryState, revision: { increment: 1 } },
        })
        const event = await tx.orderEvent.create({
          data: {
            orderId,
            actorId,
            action: input.action,
            fromStatus: order.status,
            toStatus: target,
            operationId: input.operationId,
            actionHash,
            reason: input.reason ?? null,
          },
        })
        return this.result(tx, orderId, event.id, false)
      }, budget)
    } catch (error) {
      if (isLockTimeout(error) || errorCode(error) === 'P2028')
        throw new DomainError(503, 'ORDER_BUSY', 'Order is busy; retry the same operation')
      if (errorCode(error) === 'P2002') {
        const prior = await this.db.orderEvent.findUnique({
          where: { operationId: input.operationId },
        })
        if (prior) {
          if (prior.actionHash !== actionHash)
            throw new DomainError(
              409,
              'OPERATION_CONFLICT',
              'Operation ID was used for another action',
            )
          return this.db.$transaction((tx) => this.result(tx, orderId, prior.id, true), budget)
        }
        throw new DomainError(409, 'TRACKING_CONFLICT', 'Tracking number is already used')
      }
      throw error
    }
  }

  private async confirmCodPayment(
    tx: Tx,
    orderId: string,
    actorId: string,
    actionHash: string,
    input: Input,
    order: { currency: string; totalAmount: Prisma.Decimal; inventoryState: string },
  ) {
    if (order.inventoryState !== 'Committed' || order.currency !== 'UAH')
      throw new DomainError(409, 'COD_NOT_ELIGIBLE', 'Order is not eligible for COD confirmation')
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "payments" WHERE "orderId" = ${orderId}::uuid FOR UPDATE
    `
    if (!locked) throw new DomainError(409, 'PAYMENT_MISSING', 'Payment record is missing')
    const payment = await tx.payment.findUniqueOrThrow({ where: { orderId } })
    const totalMinor = decimalToMinor(order.totalAmount)
    if (
      payment.method !== 'Cash' ||
      payment.status !== 'Pending' ||
      payment.paidAt !== null ||
      payment.provider !== null ||
      payment.transactionId !== null ||
      decimalToMinor(payment.amount) !== totalMinor ||
      input.amountMinor !== totalMinor
    )
      throw new DomainError(409, 'COD_AMOUNT_CONFLICT', 'COD payment or full amount does not match')
    const recordedAt = new Date()
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'Paid', paidAt: recordedAt },
    })
    await tx.paymentEvent.create({
      data: {
        orderId,
        paymentId: payment.id,
        actorId,
        operationId: input.operationId,
        actionHash,
        amountMinor: BigInt(totalMinor),
        currency: 'UAH',
        recordedAt,
      },
    })
  }

  private async release(
    tx: Tx,
    orderId: string,
    actorId: string,
    reason: string,
    items: { sourceProductId: string | null; quantity: number }[],
  ) {
    const quantities = new Map<string, number>()
    for (const item of items) {
      if (!item.sourceProductId)
        throw new DomainError(409, 'RESERVE_INCOMPLETE', 'Reserved product reference is missing')
      quantities.set(
        item.sourceProductId,
        (quantities.get(item.sourceProductId) ?? 0) + item.quantity,
      )
    }
    if (!quantities.size)
      throw new DomainError(409, 'RESERVE_INCOMPLETE', 'Reserved order has no items')
    for (const [productId, quantity] of [...quantities].sort(([a], [b]) => a.localeCompare(b))) {
      const reserve = await tx.stockMovement.findUnique({
        where: { movementKey: `reserve:${orderId}:${productId}` },
      })
      if (
        !reserve ||
        reserve.orderId !== orderId ||
        reserve.productId !== productId ||
        reserve.kind !== 'Reserve' ||
        reserve.delta !== -quantity
      )
        throw new DomainError(409, 'RESERVE_INCOMPLETE', 'Stock reservation evidence is missing')
      await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "products" WHERE "id" = ${productId}::uuid FOR UPDATE
      `
      const changed = await tx.product.updateMany({
        where: { id: productId, stockQuantity: { lte: 1_000_000 - quantity } },
        data: { stockQuantity: { increment: quantity }, revision: { increment: 1 } },
      })
      if (changed.count !== 1)
        throw new DomainError(409, 'STOCK_CONFLICT', 'Unable to release reserved stock')
      const product = await tx.product.findUniqueOrThrow({
        where: { id: productId },
        select: { stockQuantity: true },
      })
      await tx.stockMovement.create({
        data: {
          productId,
          orderId,
          actorId,
          kind: 'Release',
          delta: quantity,
          balanceAfter: product.stockQuantity,
          movementKey: `release:${orderId}:${productId}`,
          reason,
        },
      })
    }
  }

  private async result(tx: Tx, orderId: string, eventId: string, replayed: boolean) {
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        revision: true,
        inventoryState: true,
        shippingAddress: { select: { trackingNumber: true } },
      },
    })
    return orderTransitionResponse.parse({
      data: {
        orderId: order.id,
        eventId,
        status: order.status,
        revision: order.revision,
        inventoryState: order.inventoryState,
        trackingNumber: order.shippingAddress?.trackingNumber ?? null,
      },
      replayed,
    })
  }
}
