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
const { stockAdjustmentInput, stockAdjustmentResponse } = require('../dist/contracts/v1/schema')

test('C2.4 baseline, idempotent adjustment, concurrent stock and archive history', async () => {
  assert.equal(process.env.NODE_ENV, 'test')
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert.equal(db.hostname, 'localhost')
  assert.equal(db.pathname, '/coffeo')
  const app = buildApp()
  const key = process.env.INTERNAL_API_KEY
  const email = `c24-${randomUUID()}@example.test`
  let userId
  let productId
  try {
    const user = await prisma.user.create({
      data: { email, passwordHash: 'synthetic-hash', role: 'Admin' },
    })
    userId = user.id
    const identity = newSessionIdentity()
    const refreshToken = mintRefresh({
      userId,
      sid: identity.sid,
      jti: identity.jti,
      issuedAt: identity.issuedAt,
      expiresAt: identity.expiresAt,
      keyId: signingKeyId,
    })
    await prisma.session.create({
      data: {
        id: identity.sid,
        userId,
        refreshToken: hashToken(refreshToken),
        currentJti: identity.jti,
        currentIssuedAt: new Date(identity.issuedAt * 1000),
        expiresAt: new Date(identity.expiresAt * 1000),
        signingKeyId,
      },
    })
    const cookie = `accessToken=${mintAccess(user, identity.sid)}`
    const inject = (method, url, payload, authorized = true) =>
      app.inject({
        method,
        url,
        headers: { 'x-coffeo-api-key': key, ...(authorized ? { cookie } : {}) },
        ...(payload === undefined ? {} : { payload }),
      })
    const created = await inject('POST', '/v1/admin/products', {
      name: `Synthetic C24 ${randomUUID()}`,
      category: 'Equipment',
      priceMinor: 12000,
      currency: 'UAH',
      isActive: true,
      initialStockQuantity: 5,
    })
    assert.equal(created.statusCode, 201, created.body)
    productId = created.json().data.id
    const url = `/v1/admin/products/${productId}/stock-adjustments`
    const baseline = await prisma.stockMovement.findMany({ where: { productId } })
    assert.equal(baseline.length, 1)
    assert.equal(baseline[0].kind, 'Baseline')
    assert.equal(baseline[0].balanceAfter, 5)
    assert.equal(
      (
        await inject(
          'POST',
          url,
          { delta: 1, reason: 'Synthetic count', operationId: randomUUID() },
          false,
        )
      ).statusCode,
      401,
    )
    assert.equal(
      stockAdjustmentInput.safeParse({ delta: 0, reason: 'Count', operationId: randomUUID() })
        .success,
      false,
    )

    const operationId = randomUUID()
    const adjustment = { delta: -2, reason: 'Synthetic count', operationId }
    const first = await inject('POST', url, adjustment)
    assert.equal(first.statusCode, 200, first.body)
    const movement = stockAdjustmentResponse.parse(first.json()).data
    assert.equal(movement.balanceAfter, 3)
    assert.equal((await inject('POST', url, adjustment)).json().data.id, movement.id)
    const changed = await inject('POST', url, { ...adjustment, delta: -1 })
    assert.equal(changed.statusCode, 409)
    assert.equal(changed.json().error.code, 'OPERATION_CONFLICT')
    assert.equal(
      (await inject('POST', url, { delta: -4, reason: 'Too much', operationId: randomUUID() }))
        .statusCode,
      409,
    )

    const concurrent = await Promise.all([
      inject('POST', url, { delta: 2, reason: 'Synthetic intake', operationId: randomUUID() }),
      inject('POST', url, { delta: -1, reason: 'Synthetic recount', operationId: randomUUID() }),
    ])
    assert.deepEqual(
      concurrent.map((r) => r.statusCode),
      [200, 200],
    )
    const shared = { delta: 1, reason: 'Same retry', operationId: randomUUID() }
    const repeated = await Promise.all([inject('POST', url, shared), inject('POST', url, shared)])
    assert.deepEqual(
      repeated.map((r) => r.statusCode),
      [200, 200],
    )
    assert.equal(repeated[0].json().data.id, repeated[1].json().data.id)
    const current = await prisma.product.findUniqueOrThrow({ where: { id: productId } })
    assert.equal(current.stockQuantity, 5)
    assert.equal(current.revision, 4)
    assert.equal(await prisma.stockMovement.count({ where: { productId } }), 5)
    const exhaust = { delta: -5, reason: 'Synthetic exhaust', operationId: randomUUID() }
    const exhaustRetries = await Promise.all([
      inject('POST', url, exhaust),
      inject('POST', url, exhaust),
    ])
    assert.deepEqual(
      exhaustRetries.map((r) => r.statusCode),
      [200, 200],
    )
    assert.equal(exhaustRetries[0].json().data.id, exhaustRetries[1].json().data.id)
    assert.equal(exhaustRetries[0].json().data.balanceAfter, 0)
    const depleted = await prisma.product.findUniqueOrThrow({ where: { id: productId } })
    assert.equal(depleted.stockQuantity, 0)
    assert.equal(depleted.revision, 5)
    assert.equal(await prisma.stockMovement.count({ where: { productId } }), 6)
    const archived = await inject('PATCH', `/v1/admin/products/${productId}`, {
      expectedRevision: depleted.revision,
      isActive: false,
    })
    assert.equal(archived.statusCode, 200, archived.body)
    assert.equal((await inject('GET', `/v1/products/${productId}`)).statusCode, 404)
    assert.equal(await prisma.stockMovement.count({ where: { productId } }), 6)
    await prisma.user.update({ where: { id: userId }, data: { role: 'Customer' } })
    assert.equal(
      (await inject('POST', url, { delta: 1, reason: 'Denied', operationId: randomUUID() }))
        .statusCode,
      403,
    )
  } finally {
    if (productId) {
      await prisma.stockMovement.deleteMany({ where: { productId } })
      await prisma.product.delete({ where: { id: productId } })
    }
    if (userId) await prisma.user.delete({ where: { id: userId } })
    await app.close()
    await prisma.$disconnect()
  }
})
