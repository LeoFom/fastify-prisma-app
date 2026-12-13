const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { buildApp } = require('../dist/app')
const { prisma } = require('../dist/config/prisma')
const {
  mintAccess,
  mintRefresh,
  newSessionIdentity,
  signingKeyId,
} = require('../dist/modules/auth/session-tokens')
const { hashToken } = require('../dist/utils/hash-token')

test('C4.2 transitions preserve stock, history, revision and operation identity', async () => {
  assert.equal(process.env.NODE_ENV, 'test')
  const database = new URL(process.env.DATABASE_URL ?? '')
  assert.match(database.hostname, /^(localhost|127\.0\.0\.1)$/)
  assert.equal(database.pathname, '/coffeo')
  const app = buildApp()
  const userIds = []
  const orderIds = []
  const productIds = []
  const tag = randomUUID().slice(0, 8)
  const actor = async (role) => {
    const user = await prisma.user.create({
      data: { email: `c42-${randomUUID()}@example.test`, passwordHash: 'synthetic-hash', role },
    })
    userIds.push(user.id)
    const identity = newSessionIdentity()
    const refresh = mintRefresh({
      userId: user.id,
      sid: identity.sid,
      jti: identity.jti,
      issuedAt: identity.issuedAt,
      expiresAt: identity.expiresAt,
      keyId: signingKeyId,
    })
    await prisma.session.create({
      data: {
        id: identity.sid,
        userId: user.id,
        refreshToken: hashToken(refresh),
        currentJti: identity.jti,
        currentIssuedAt: new Date(identity.issuedAt * 1000),
        expiresAt: new Date(identity.expiresAt * 1000),
        signingKeyId,
      },
    })
    return { id: user.id, cookie: `accessToken=${mintAccess(user, identity.sid)}` }
  }
  const makeProduct = async () => {
    const product = await prisma.product.create({
      data: {
        slug: `c42-${randomUUID()}`,
        name: 'Synthetic transition coffee',
        category: 'Coffee',
        price: '23.49',
        currency: 'UAH',
        stockQuantity: 10,
      },
    })
    productIds.push(product.id)
    return product
  }
  const makeOrder = async (userId, product, inventoryState = 'Reserved', reserve = true) => {
    const order = await prisma.order.create({
      data: {
        userId,
        orderNumber: `C42-${tag}-${randomUUID()}`,
        status: 'Pending',
        inventoryState,
        email: 'synthetic@example.test',
        subtotalAmount: '46.98',
        totalAmount: '46.98',
        currency: 'UAH',
        items: {
          create: {
            productId: product?.id ?? null,
            sourceProductId: inventoryState === 'Reserved' ? product?.id : null,
            productName: 'Synthetic transition coffee',
            productSlug: product?.slug ?? 'legacy-fixture',
            category: 'Coffee',
            unitPrice: '23.49',
            quantity: 2,
          },
        },
        shippingAddress: {
          create: {
            firstName: 'Synthetic',
            lastName: 'Buyer',
            country: 'UA',
            city: 'Synthetic city',
            addressLine1: 'Synthetic warehouse',
            deliveryMethod: 'np_warehouse',
            cityRef: 'synthetic-city',
            warehouseRef: 'synthetic-warehouse',
          },
        },
      },
    })
    orderIds.push(order.id)
    if (reserve) {
      const reserved = await prisma.product.update({
        where: { id: product.id },
        data: { stockQuantity: { decrement: 2 } },
      })
      await prisma.stockMovement.create({
        data: {
          productId: product.id,
          orderId: order.id,
          kind: 'Reserve',
          delta: -2,
          balanceAfter: reserved.stockQuantity,
          movementKey: `reserve:${order.id}:${product.id}`,
        },
      })
    }
    return order
  }
  const request = (who, id, body) =>
    app.inject({
      method: 'POST',
      url: `/v1/admin/orders/${id}/actions`,
      headers: {
        'x-coffeo-api-key': process.env.INTERNAL_API_KEY,
        ...(who ? { cookie: who.cookie } : {}),
      },
      payload: body,
    })
  try {
    await app.ready()
    const customer = await actor('Customer')
    const admin = await actor('Admin')
    const product = await makeProduct()
    const cancelOrder = await makeOrder(customer.id, product)
    const cancel = {
      action: 'cancel',
      operationId: randomUUID(),
      expectedRevision: 0,
      reason: 'Customer requested cancellation',
    }
    assert.equal((await request(null, cancelOrder.id, cancel)).statusCode, 401)
    assert.equal((await request(customer, cancelOrder.id, cancel)).statusCode, 403)
    assert.equal(
      (await request(admin, cancelOrder.id, { ...cancel, reason: undefined })).statusCode,
      400,
    )
    const first = await request(admin, cancelOrder.id, cancel)
    assert.equal(first.statusCode, 200, first.body)
    assert.equal(first.json().data.inventoryState, 'Released')
    assert.equal(first.json().data.revision, 1)
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stockQuantity,
      10,
    )
    const replay = await request(admin, cancelOrder.id, cancel)
    assert.equal(replay.statusCode, 200, replay.body)
    assert.equal(replay.json().replayed, true)
    assert.equal(replay.headers['idempotency-replayed'], 'true')
    assert.equal(
      (await request(admin, cancelOrder.id, { ...cancel, reason: 'Different reason' })).statusCode,
      409,
    )
    assert.equal(
      (
        await request(admin, cancelOrder.id, {
          ...cancel,
          operationId: randomUUID(),
          expectedRevision: 1,
        })
      ).statusCode,
      409,
    )
    assert.equal(
      await prisma.stockMovement.count({ where: { orderId: cancelOrder.id, kind: 'Release' } }),
      1,
    )
    assert.equal(
      await prisma.orderEvent.count({ where: { orderId: cancelOrder.id, action: 'cancel' } }),
      1,
    )

    const active = await makeOrder(customer.id, product)
    const accept = await request(admin, active.id, {
      action: 'accept',
      operationId: randomUUID(),
      expectedRevision: 0,
    })
    assert.equal(accept.statusCode, 200, accept.body)
    assert.equal(accept.json().data.status, 'Processing')
    assert.equal(
      (
        await request(admin, active.id, {
          action: 'ship',
          operationId: randomUUID(),
          expectedRevision: 1,
        })
      ).statusCode,
      400,
    )
    assert.equal(
      (
        await request(admin, active.id, {
          action: 'ship',
          operationId: randomUUID(),
          expectedRevision: 1,
          trackingNumber: 'bad',
        })
      ).statusCode,
      400,
    )
    const ship = await request(admin, active.id, {
      action: 'ship',
      operationId: randomUUID(),
      expectedRevision: 1,
      trackingNumber: '20450000000001',
    })
    assert.equal(ship.statusCode, 200, ship.body)
    assert.equal(ship.json().data.inventoryState, 'Committed')
    assert.equal(ship.json().data.trackingNumber, '20450000000001')
    assert.equal(
      (
        await request(admin, active.id, {
          action: 'cancel',
          operationId: randomUUID(),
          expectedRevision: 2,
          reason: 'Too late to cancel',
        })
      ).statusCode,
      409,
    )
    const deliver = await request(admin, active.id, {
      action: 'deliver',
      operationId: randomUUID(),
      expectedRevision: 2,
    })
    assert.equal(deliver.statusCode, 200, deliver.body)
    assert.equal(deliver.json().data.status, 'Delivered')
    assert.equal(
      await prisma.stockMovement.count({ where: { orderId: active.id, kind: 'Release' } }),
      0,
    )
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stockQuantity,
      8,
    )

    const legacy = await makeOrder(customer.id, product, 'LegacyUntracked', false)
    const legacyCancel = await request(admin, legacy.id, { ...cancel, operationId: randomUUID() })
    assert.equal(legacyCancel.statusCode, 200, legacyCancel.body)
    assert.equal(legacyCancel.json().data.inventoryState, 'LegacyUntracked')
    assert.equal(
      await prisma.stockMovement.count({ where: { orderId: legacy.id, kind: 'Release' } }),
      0,
    )

    const broken = await makeOrder(customer.id, product, 'Reserved', false)
    const missingEvidence = await request(admin, broken.id, {
      ...cancel,
      operationId: randomUUID(),
    })
    assert.equal(missingEvidence.statusCode, 409, missingEvidence.body)
    assert.equal(
      (await prisma.order.findUniqueOrThrow({ where: { id: broken.id } })).status,
      'Pending',
    )
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stockQuantity,
      8,
    )
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${broken.id}::uuid FOR UPDATE`
      const blocked = request(admin, broken.id, {
        action: 'accept',
        operationId: randomUUID(),
        expectedRevision: 0,
      })
      const response = await blocked
      assert.equal(response.statusCode, 503, response.body)
      assert.equal(response.json().error.code, 'ORDER_BUSY')
    })
    assert.equal(
      (await prisma.order.findUniqueOrThrow({ where: { id: broken.id } })).status,
      'Pending',
    )
    const concurrent = await makeOrder(customer.id, product)
    const concurrentAction = {
      action: 'cancel',
      operationId: randomUUID(),
      expectedRevision: 0,
      reason: 'Concurrent cancellation fixture',
    }
    let pending
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${concurrent.id}::uuid FOR UPDATE`
      pending = Promise.all([
        request(admin, concurrent.id, concurrentAction),
        request(admin, concurrent.id, concurrentAction),
      ])
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    const concurrentResults = await pending
    assert.deepEqual(concurrentResults.map((result) => result.statusCode).sort(), [200, 200])
    assert.equal(concurrentResults.filter((result) => result.json().replayed).length, 1)
    assert.equal(
      await prisma.stockMovement.count({ where: { orderId: concurrent.id, kind: 'Release' } }),
      1,
    )
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stockQuantity,
      8,
    )
  } finally {
    if (orderIds.length) {
      await prisma.stockMovement.deleteMany({ where: { orderId: { in: orderIds } } })
      await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } })
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } })
    }
    if (productIds.length) await prisma.product.deleteMany({ where: { id: { in: productIds } } })
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await app.close()
    await prisma.$disconnect()
  }
})
