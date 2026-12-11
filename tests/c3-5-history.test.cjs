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

test('C3.5 keeps legacy USD history and blocks the retired writer and cascading user deletion', async () => {
  assert.equal(process.env.NODE_ENV, 'test', 'Only an isolated test database may be used')
  const app = buildApp()
  const users = []
  let orderId
  let productId
  const headers = (actor) => ({
    'x-coffeo-api-key': process.env.INTERNAL_API_KEY,
    cookie: actor.cookie,
  })
  const newUser = async () => {
    const user = await prisma.user.create({
      data: { email: `history-${randomUUID()}@example.test`, passwordHash: 'synthetic-hash' },
    })
    users.push(user.id)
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
  try {
    await app.ready()
    const owner = await newUser()
    const stranger = await newUser()
    const product = await prisma.product.create({
      data: {
        name: 'Synthetic legacy USD product',
        slug: `legacy-history-${randomUUID()}`,
        category: 'Coffee',
        price: '19.99',
        currency: 'USD',
        stockQuantity: 3,
      },
    })
    productId = product.id
    const order = await prisma.order.create({
      data: {
        userId: owner.id,
        orderNumber: `LEGACY-${randomUUID()}`,
        status: 'Pending',
        email: 'synthetic-history@example.test',
        subtotalAmount: '19.99',
        shippingAmount: '3.50',
        discountAmount: '0.00',
        totalAmount: '23.49',
        currency: 'USD',
        items: {
          create: {
            productId,
            productName: 'Synthetic legacy USD product',
            productSlug: product.slug,
            category: 'Coffee',
            unitPrice: '19.99',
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
        payment: { create: { amount: '23.49', method: 'Cash', status: 'Pending' } },
      },
    })
    orderId = order.id
    assert.equal(order.inventoryState, 'LegacyUntracked')
    const before = await prisma.order.findUniqueOrThrow({ where: { id: orderId } })
    const fk = await prisma.$queryRaw`
      SELECT pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conname = 'orders_userId_fkey'
    `
    assert.match(fk[0].definition, /ON DELETE RESTRICT/)
    const listed = await app.inject({ method: 'GET', url: '/orders', headers: headers(owner) })
    assert.equal(listed.statusCode, 200, listed.body)
    assert.equal(listed.json().length, 1)
    assert.equal(listed.json()[0].currency, 'USD')
    assert.equal(listed.json()[0].totalAmount, 23.49)
    assert.equal(listed.json()[0].items[0].unitPrice, 19.99)
    const detail = await app.inject({
      method: 'GET',
      url: `/orders/${orderId}`,
      headers: headers(owner),
    })
    assert.equal(detail.statusCode, 200, detail.body)
    assert.equal(detail.json().totalAmount, 23.49)
    const foreign = await app.inject({
      method: 'GET',
      url: `/orders/${orderId}`,
      headers: headers(stranger),
    })
    assert.equal(foreign.statusCode, 404)

    await prisma.cart.create({ data: { userId: owner.id, revision: 1 } })
    await prisma.cartItem.create({
      data: { userId: owner.id, productId, quantity: 1, priceAtAdding: '19.99', currency: 'USD' },
    })
    const legacyPost = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: headers(owner),
      payload: {
        contact: { firstName: 'Synthetic', lastName: 'Buyer', phone: '+380000000000' },
        delivery: { method: 'courier', address: 'Synthetic address' },
        payment: { method: 'cash_on_delivery' },
      },
    })
    assert.equal(legacyPost.statusCode, 501, legacyPost.body)
    assert.equal(await prisma.order.count({ where: { userId: owner.id } }), 1)
    assert.equal(await prisma.cartItem.count({ where: { userId: owner.id } }), 1)
    assert.equal(await prisma.stockMovement.count({ where: { orderId } }), 0)
    assert.equal(await prisma.orderEvent.count({ where: { orderId } }), 0)
    await assert.rejects(
      prisma.user.delete({ where: { id: owner.id } }),
      (error) => error.code === 'P2003',
    )
    const after = await prisma.order.findUniqueOrThrow({ where: { id: orderId } })
    for (const field of ['subtotalAmount', 'shippingAmount', 'discountAmount', 'totalAmount'])
      assert.equal(after[field].toString(), before[field].toString())
    assert.equal(after.currency, 'USD')
    assert.equal(after.inventoryState, 'LegacyUntracked')
  } finally {
    if (orderId) await prisma.order.deleteMany({ where: { id: orderId } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    if (productId) await prisma.product.deleteMany({ where: { id: productId } })
    await app.close()
    await prisma.$disconnect()
  }
})
