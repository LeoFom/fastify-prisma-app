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

test('C4.4 COD confirmation records exactly one paid receipt for a delivered order', async () => {
  assert.equal(process.env.NODE_ENV, 'test')
  const database = new URL(process.env.DATABASE_URL ?? '')
  assert.match(database.hostname, /^(localhost|127\.0\.0\.1)$/)
  assert.equal(database.pathname, '/coffeo')
  const app = buildApp()
  const userIds = []
  const orderIds = []
  const actor = async (role) => {
    const user = await prisma.user.create({
      data: { email: `c44-${randomUUID()}@example.test`, passwordHash: 'synthetic-hash', role },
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
  const makeOrder = async (userId, options = {}) => {
    const order = await prisma.order.create({
      data: {
        userId,
        orderNumber: `C44-${randomUUID()}`,
        status: options.status ?? 'Delivered',
        inventoryState: options.status === 'Cancelled' ? 'Released' : 'Committed',
        email: 'synthetic@example.test',
        subtotalAmount: '46.98',
        totalAmount: '46.98',
        currency: options.currency ?? 'UAH',
        payment: {
          create: {
            amount: options.paymentAmount ?? '46.98',
            method: options.method ?? 'Cash',
            status: 'Pending',
          },
        },
      },
    })
    orderIds.push(order.id)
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
  const summary = (who) =>
    app.inject({
      method: 'GET',
      url: '/v1/admin/cod-receipts/summary',
      headers: {
        'x-coffeo-api-key': process.env.INTERNAL_API_KEY,
        ...(who ? { cookie: who.cookie } : {}),
      },
    })
  try {
    await app.ready()
    const customer = await actor('Customer')
    const admin = await actor('Admin')
    const delivered = await makeOrder(customer.id)
    assert.equal((await summary(null)).statusCode, 401)
    assert.equal((await summary(customer)).statusCode, 403)
    const input = {
      action: 'confirmCodPayment',
      operationId: randomUUID(),
      expectedRevision: 0,
      amountMinor: 4698,
    }
    assert.equal((await request(null, delivered.id, input)).statusCode, 401)
    assert.equal((await request(customer, delivered.id, input)).statusCode, 403)
    assert.equal(
      (await request(admin, delivered.id, { ...input, amountMinor: undefined })).statusCode,
      400,
    )
    assert.equal(
      (await request(admin, delivered.id, { ...input, amountMinor: 4697 })).statusCode,
      409,
    )
    assert.equal(
      (await request(admin, delivered.id, { ...input, expectedRevision: 4 })).statusCode,
      409,
    )
    assert.equal(await prisma.paymentEvent.count({ where: { orderId: delivered.id } }), 0)
    const first = await request(admin, delivered.id, input)
    assert.equal(first.statusCode, 200, first.body)
    assert.equal(first.json().data.status, 'Delivered')
    assert.equal(first.json().data.revision, 1)
    assert.equal(first.json().replayed, false)
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: delivered.id } })
    assert.equal(payment.status, 'Paid')
    assert.ok(payment.paidAt instanceof Date)
    const receipt = await prisma.paymentEvent.findUniqueOrThrow({
      where: { paymentId: payment.id },
    })
    assert.equal(receipt.actorId, admin.id)
    assert.equal(receipt.operationId, input.operationId)
    assert.equal(receipt.amountMinor, 4698n)
    assert.equal(receipt.currency, 'UAH')
    assert.equal(receipt.recordedAt.getTime(), payment.paidAt.getTime())
    assert.equal(
      await prisma.orderEvent.count({
        where: { orderId: delivered.id, action: 'confirmCodPayment' },
      }),
      1,
    )
    const replay = await request(admin, delivered.id, input)
    assert.equal(replay.statusCode, 200, replay.body)
    assert.equal(replay.json().replayed, true)
    assert.equal(replay.headers['idempotency-replayed'], 'true')
    assert.equal(
      (await request(admin, delivered.id, { ...input, amountMinor: 4699 })).statusCode,
      409,
    )
    assert.equal(
      (
        await request(admin, delivered.id, {
          ...input,
          operationId: randomUUID(),
          expectedRevision: 1,
        })
      ).statusCode,
      409,
    )
    assert.equal(await prisma.paymentEvent.count({ where: { orderId: delivered.id } }), 1)

    const pending = await makeOrder(customer.id, { status: 'Pending' })
    const cancelled = await makeOrder(customer.id, { status: 'Cancelled' })
    const wrongCurrency = await makeOrder(customer.id, { currency: 'USD' })
    const wrongPayment = await makeOrder(customer.id, { paymentAmount: '45.00' })
    const wrongMethod = await makeOrder(customer.id, { method: 'Card' })
    for (const order of [pending, cancelled, wrongCurrency, wrongPayment, wrongMethod]) {
      const rejected = await request(admin, order.id, { ...input, operationId: randomUUID() })
      assert.equal(rejected.statusCode, 409, rejected.body)
      assert.equal(
        (await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).status,
        'Pending',
      )
    }
    const receipts = await prisma.paymentEvent.aggregate({
      where: { orderId: { in: orderIds }, currency: 'UAH' },
      _sum: { amountMinor: true },
    })
    assert.equal(receipts._sum.amountMinor, 4698n) // Pending and Cancelled are not receipts.
    const reported = await summary(admin)
    assert.equal(reported.statusCode, 200, reported.body)
    assert.equal(reported.json().data.currency, 'UAH')
    assert.ok(Number(reported.json().data.totalMinor) >= 4698)
    assert.ok(reported.json().data.count >= 1)
  } finally {
    if (orderIds.length) {
      await prisma.paymentEvent.deleteMany({ where: { orderId: { in: orderIds } } })
      await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } })
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } })
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await app.close()
    await prisma.$disconnect()
  }
})
