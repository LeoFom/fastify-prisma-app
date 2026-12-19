import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../config/prisma'
import { sendMappedError } from '../../shared/http/errors'
import { authMiddleware } from '../../shared/plugins/auth'
import { adminMiddleware } from '../../shared/plugins/admin'
import { ProductWriteController } from '../../modules/product/product-write.controller'
import { ProductListController } from '../../modules/product/product-list.controller'
import { StockAdjustmentController } from '../../modules/product/stock-adjustment.controller'
import { CartRevisionService } from '../../modules/cart/cart-revision.service'
import { QuoteService } from '../../modules/checkout/quote.service'
import { CheckoutService } from '../../modules/checkout/checkout.service'
import { deliveryLookup } from '../../modules/nova-poshta/delivery-lookup.service'
import { OrderQueryController } from '../../modules/order/order-query.controller'
import { OrderTransitionController } from '../../modules/order/order-transition.controller'
import { productInclude, toProductDTO, toProfileDTO } from './mappers'
import {
  productIdParam,
  productSlugParam,
  productResponse,
  profilePatch,
  profileResponse,
  reservedCartWrite,
  cartPatchInput,
  reservedCheckoutWrite,
  quoteRequest,
  deliveryCitiesResponse,
  deliveryWarehousesResponse,
} from './schema'

function fail(
  reply: FastifyReply,
  request: FastifyRequest,
  status: number,
  code: string,
  message: string,
  fieldErrors: Record<string, string[]> = {},
) {
  return reply.code(status).send({ error: { code, message, fieldErrors, requestId: request.id } })
}

export async function v1Routes(app: FastifyInstance) {
  const productWrites = new ProductWriteController()
  const productList = new ProductListController()
  const stockAdjustments = new StockAdjustmentController()
  const carts = new CartRevisionService(prisma)
  const quotes = new QuoteService(prisma)
  const checkout = new CheckoutService(prisma)
  const orderQueries = new OrderQueryController()
  const orderTransitions = new OrderTransitionController()
  app.addHook('onSend', async (request, reply, payload) => {
    if (reply.statusCode < 400 || !payload || typeof payload !== 'string') return payload
    try {
      const parsed: unknown = JSON.parse(payload)
      if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) return payload
      return JSON.stringify({
        error: {
          code:
            reply.statusCode === 401
              ? 'UNAUTHORIZED'
              : reply.statusCode === 403
                ? 'FORBIDDEN'
                : 'REQUEST_FAILED',
          message:
            reply.statusCode === 401
              ? 'Unauthorized'
              : reply.statusCode === 403
                ? 'Forbidden'
                : 'Request failed',
          fieldErrors: {},
          requestId: request.id,
        },
      })
    } catch {
      return payload
    }
  })

  app.setErrorHandler((error, request, reply) => sendMappedError(request, reply, error))

  app.setNotFoundHandler((request, reply) =>
    fail(reply, request, 404, 'NOT_FOUND', 'Resource not found'),
  )

  app.get('/products', productList.publicList)
  app.get(
    '/admin/products',
    { preHandler: [authMiddleware, adminMiddleware] },
    productList.adminList,
  )

  app.get('/products/:id', async (request, reply) => {
    const { id } = productIdParam.parse(request.params)
    const row = await prisma.product.findFirst({
      where: { id, isActive: true },
      include: productInclude,
    })
    if (!row) return fail(reply, request, 404, 'NOT_FOUND', 'Product not found')
    return reply.send(productResponse.parse({ data: toProductDTO(row) }))
  })

  app.get('/products/slug/:slug', async (request, reply) => {
    const { slug } = productSlugParam.parse(request.params)
    const row = await prisma.product.findFirst({
      where: { slug, isActive: true },
      include: productInclude,
    })
    if (!row) return fail(reply, request, 404, 'NOT_FOUND', 'Product not found')
    return reply.send(productResponse.parse({ data: toProductDTO(row) }))
  })

  app.get('/profile/me', { preHandler: authMiddleware }, async (request, reply) => {
    const row = await prisma.profile.findUnique({ where: { userId: request.user.userId } })
    return reply.send(profileResponse.parse({ data: row ? toProfileDTO(row) : null }))
  })

  app.patch('/profile/me', { preHandler: authMiddleware }, async (request, reply) => {
    const input = profilePatch.parse(request.body)
    const row = await prisma.profile.upsert({
      where: { userId: request.user.userId },
      create: { userId: request.user.userId, ...input },
      update: input,
    })
    return reply.send(profileResponse.parse({ data: toProfileDTO(row) }))
  })

  app.get('/cart', { preHandler: authMiddleware }, async (request) =>
    carts.get(request.user.userId),
  )
  app.get('/delivery/cities', async (request) => {
    const { query } = z
      .strictObject({ query: z.string().trim().min(2).max(100) })
      .parse(request.query)
    return deliveryCitiesResponse.parse({ data: await deliveryLookup.searchCities(query) })
  })
  app.get('/delivery/warehouses', async (request) => {
    const { cityRef, method, query } = z
      .strictObject({
        cityRef: z.string().trim().min(1).max(100),
        method: z.enum(['np_warehouse', 'np_postomat']),
        query: z.string().trim().max(100).optional(),
      })
      .parse(request.query)
    return deliveryWarehousesResponse.parse({
      data: (await deliveryLookup.listWarehouses(cityRef, method, query)).map((row) => ({
        ref: row.ref,
        cityRef: row.cityRef,
        cityLabel: row.cityLabel,
        label: row.label,
        number: row.number,
        shortAddress: row.shortAddress,
        kind: row.kind,
      })),
    })
  })
  app.post('/cart/items', { preHandler: authMiddleware }, async (request, reply) => {
    const input = reservedCartWrite.parse(request.body)
    const cart = await carts.add(
      request.user.userId,
      input.productId,
      input.quantity,
      input.expectedRevision,
    )
    return reply.code(201).send(cart)
  })
  app.patch('/cart/items/:id', { preHandler: authMiddleware }, async (request) => {
    const { id } = z.strictObject({ id: z.uuid() }).parse(request.params)
    const input = cartPatchInput.parse(request.body)
    return carts.setQuantity(request.user.userId, id, input.quantity, input.expectedRevision)
  })
  app.delete('/cart/items/:id', { preHandler: authMiddleware }, async (request) => {
    const { id } = z.strictObject({ id: z.uuid() }).parse(request.params)
    const { expectedRevision } = z
      .strictObject({ expectedRevision: z.coerce.number().int().nonnegative() })
      .parse(request.query)
    return carts.remove(request.user.userId, id, expectedRevision)
  })
  app.post('/checkout/quotes', { preHandler: authMiddleware }, async (request, reply) => {
    const input = quoteRequest.parse(request.body)
    return reply.code(201).send(await quotes.create(request.user.userId, input))
  })
  app.post('/orders', { preHandler: authMiddleware }, async (request, reply) => {
    const input = reservedCheckoutWrite.parse(request.body)
    const key = z.uuid().parse(request.headers['idempotency-key'])
    const result = await checkout.create(request.user.userId, request.user.email, input, key)
    if (result.replayed) reply.header('Idempotency-Replayed', 'true')
    return reply.code(result.replayed ? 200 : 201).send(result.receipt)
  })
  app.get('/orders', { preHandler: authMiddleware }, orderQueries.listCustomer)
  app.get('/orders/:id', { preHandler: authMiddleware }, orderQueries.getCustomer)
  app.get(
    '/admin/orders',
    { preHandler: [authMiddleware, adminMiddleware] },
    orderQueries.listAdmin,
  )
  app.get(
    '/admin/cod-receipts/summary',
    { preHandler: [authMiddleware, adminMiddleware] },
    orderQueries.codReceiptsSummary,
  )
  app.get(
    '/admin/orders/:id',
    { preHandler: [authMiddleware, adminMiddleware] },
    orderQueries.getAdmin,
  )
  app.post(
    '/admin/orders/:id/actions',
    { preHandler: [authMiddleware, adminMiddleware] },
    orderTransitions.apply,
  )
  app.get('/checkout/requests/:key', { preHandler: authMiddleware }, async (request) => {
    const { key } = z.strictObject({ key: z.uuid() }).parse(request.params)
    return checkout.findRequest(request.user.userId, key)
  })
  app.post(
    '/admin/products',
    { preHandler: [authMiddleware, adminMiddleware] },
    productWrites.create,
  )
  app.patch(
    '/admin/products/:id',
    { preHandler: [authMiddleware, adminMiddleware] },
    productWrites.patch,
  )
  app.post(
    '/admin/products/:id/stock-adjustments',
    { preHandler: [authMiddleware, adminMiddleware] },
    stockAdjustments.apply,
  )
}
