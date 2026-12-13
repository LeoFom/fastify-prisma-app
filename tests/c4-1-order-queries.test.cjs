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

test('C4.1 scopes order queries, paginates admin queue and omits private internals', async () => {
  assert.equal(process.env.NODE_ENV, 'test')
  const database = new URL(process.env.DATABASE_URL ?? '')
  assert.match(database.hostname, /^(localhost|127\.0\.0\.1)$/)
  assert.equal(database.pathname, '/coffeo')

  const app = buildApp()
  const userIds = []
  const orderIds = []
  const runTag = randomUUID().slice(0, 8)
  const headers = (actor) => ({
    'x-coffeo-api-key': process.env.INTERNAL_API_KEY,
    cookie: actor.cookie,
  })
  const user = async (role = 'Customer') => {
    const row = await prisma.user.create({
      data: {
        email: `order-query-${randomUUID()}@example.test`,
        passwordHash: 'synthetic-hash',
        role,
      },
    })
    userIds.push(row.id)
    const identity = newSessionIdentity()
    const refresh = mintRefresh({
      userId: row.id,
      sid: identity.sid,
      jti: identity.jti,
      issuedAt: identity.issuedAt,
      expiresAt: identity.expiresAt,
      keyId: signingKeyId,
    })
    await prisma.session.create({
      data: {
        id: identity.sid,
        userId: row.id,
        refreshToken: hashToken(refresh),
        currentJti: identity.jti,
        currentIssuedAt: new Date(identity.issuedAt * 1000),
        expiresAt: new Date(identity.expiresAt * 1000),
        signingKeyId,
      },
    })
    return { id: row.id, cookie: `accessToken=${mintAccess(row, identity.sid)}` }
  }
  const createOrder = async (userId, number, placedAt, currency, status, paymentStatus) => {
    const row = await prisma.order.create({
      data: {
        userId,
        orderNumber: `${runTag}-${number}-${randomUUID()}`,
        placedAt: new Date(placedAt),
        status,
        email: 'synthetic-buyer@example.test',
        phone: '+380000000000',
        subtotalAmount: '23.49',
        shippingAmount: '0.00',
        discountAmount: '0.00',
        totalAmount: '23.49',
        currency,
        items: {
          create: {
            productName: `Synthetic ${number}`,
            productSlug: `synthetic-${number.toLowerCase()}`,
            category: 'Coffee',
            unitPrice: '23.49',
            discountPercent: '0.00',
            quantity: 1,
          },
        },
        shippingAddress: {
          create: {
            firstName: 'Synthetic',
            lastName: 'Buyer',
            country: 'UA',
            city: 'Synthetic city',
            addressLine1: 'Synthetic address',
          },
        },
        payment: {
          create: {
            amount: '23.49',
            method: 'Cash',
            status: paymentStatus,
            transactionId: 'internal-test-transaction',
          },
        },
      },
    })
    orderIds.push(row.id)
    return row
  }

  try {
    await app.ready()
    const owner = await user()
    const stranger = await user()
    const admin = await user('Admin')
    const old = await createOrder(
      owner.id,
      'OLD',
      '2026-01-01T12:00:00.000Z',
      'USD',
      'Pending',
      'Pending',
    )
    const recent = await createOrder(
      owner.id,
      'RECENT',
      '2026-01-03T12:00:00.000Z',
      'UAH',
      'Delivered',
      'Paid',
    )
    const other = await createOrder(
      stranger.id,
      'OTHER',
      '2026-01-02T12:00:00.000Z',
      'UAH',
      'Pending',
      'Pending',
    )
    await prisma.orderEvent.create({
      data: {
        orderId: recent.id,
        actorId: admin.id,
        action: 'created',
        toStatus: 'Delivered',
        operationId: randomUUID(),
        actionHash: 'a'.repeat(64),
        reason: 'Internal synthetic note',
      },
    })

    const ownPage = await app.inject({
      method: 'GET',
      url: '/v1/orders?page=1&pageSize=1',
      headers: headers(owner),
    })
    assert.equal(ownPage.statusCode, 200, ownPage.body)
    assert.deepEqual(ownPage.json().page, { number: 1, size: 1, total: 2 })
    assert.equal(ownPage.json().data[0].id, recent.id)
    assert.equal(ownPage.json().data[0].totalMinor, 2349)
    assert.equal('email' in ownPage.json().data[0], false)

    const ownSecond = await app.inject({
      method: 'GET',
      url: '/v1/orders?page=2&pageSize=1',
      headers: headers(owner),
    })
    assert.equal(ownSecond.statusCode, 200, ownSecond.body)
    assert.equal(ownSecond.json().data[0].id, old.id)
    assert.equal(ownSecond.json().data[0].currency, 'USD')

    const ownDetail = await app.inject({
      method: 'GET',
      url: `/v1/orders/${recent.id}`,
      headers: headers(owner),
    })
    assert.equal(ownDetail.statusCode, 200, ownDetail.body)
    assert.equal(ownDetail.json().data.items[0].unitPriceMinor, 2349)
    assert.equal(ownDetail.json().data.contact.email, 'synthetic-buyer@example.test')
    assert.equal(ownDetail.json().data.events.length, 1)
    assert.equal('reason' in ownDetail.json().data.events[0], false)
    assert.equal('transactionId' in ownDetail.json().data.payment, false)
    assert.equal('userId' in ownDetail.json().data, false)

    const foreign = await app.inject({
      method: 'GET',
      url: `/v1/orders/${other.id}`,
      headers: headers(owner),
    })
    assert.equal(foreign.statusCode, 404)
    const absent = await app.inject({
      method: 'GET',
      url: `/v1/orders/${randomUUID()}`,
      headers: headers(owner),
    })
    assert.equal(absent.statusCode, 404)
    const forbidden = await app.inject({
      method: 'GET',
      url: '/v1/admin/orders',
      headers: headers(owner),
    })
    assert.equal(forbidden.statusCode, 403)
    const anonymous = await app.inject({
      method: 'GET',
      url: '/v1/admin/orders',
      headers: { 'x-coffeo-api-key': process.env.INTERNAL_API_KEY },
    })
    assert.equal(anonymous.statusCode, 401)

    const adminList = await app.inject({
      method: 'GET',
      url: `/v1/admin/orders?number=${runTag}&pageSize=2`,
      headers: headers(admin),
    })
    assert.equal(adminList.statusCode, 200, adminList.body)
    assert.deepEqual(adminList.json().page, { number: 1, size: 2, total: 3 })
    assert.equal(adminList.json().data.length, 2)
    assert.equal('contact' in adminList.json().data[0], false)
    const filtered = await app.inject({
      method: 'GET',
      url: `/v1/admin/orders?number=${runTag}-RECENT&status=Delivered&dateFrom=2026-01-03&dateTo=2026-01-03`,
      headers: headers(admin),
    })
    assert.equal(filtered.statusCode, 200, filtered.body)
    assert.equal(filtered.json().page.total, 1)
    assert.equal(filtered.json().data[0].id, recent.id)
    for (const query of [
      'pageSize=51',
      'dateFrom=2026-01-04&dateTo=2026-01-03',
      'status=Unknown',
    ]) {
      const invalid = await app.inject({
        method: 'GET',
        url: `/v1/admin/orders?${query}`,
        headers: headers(admin),
      })
      assert.equal(invalid.statusCode, 400, invalid.body)
    }
    const adminDetail = await app.inject({
      method: 'GET',
      url: `/v1/admin/orders/${other.id}`,
      headers: headers(admin),
    })
    assert.equal(adminDetail.statusCode, 200, adminDetail.body)
    assert.equal(adminDetail.json().data.id, other.id)
    assert.equal(adminDetail.json().data.delivery.city, 'Synthetic city')
  } finally {
    if (orderIds.length) {
      await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } })
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } })
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await app.close()
    await prisma.$disconnect()
  }
})
