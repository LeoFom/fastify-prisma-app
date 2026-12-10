const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { buildApp } = require('../dist/app')
const { prisma } = require('../dist/config/prisma')
const { quoteDTO } = require('../dist/contracts/v1/schema')
const { decimalToMinor, lineTotalMinor, sumMinor } = require('../dist/shared/money/money')
const {
  QuoteService,
  assertQuoteCurrentInTransaction,
} = require('../dist/modules/checkout/quote.service')
const {
  mintAccess,
  mintRefresh,
  newSessionIdentity,
  signingKeyId,
} = require('../dist/modules/auth/session-tokens')
const { hashToken } = require('../dist/utils/hash-token')

test('C3.2 minor math is exact and rejects totals outside Order Decimal(10,2)', () => {
  assert.equal(decimalToMinor('0.01'), 1)
  assert.equal(decimalToMinor('1.25'), 125)
  assert.equal(lineTotalMinor(1, 99), 99)
  assert.equal(sumMinor([1, 2, 3]), 6)
  assert.throws(() => decimalToMinor('0.001'))
  assert.throws(() => lineTotalMinor(9_999_999_999, 2))
  assert.throws(() => sumMinor([9_999_999_999, 1]))
  assert.throws(() => lineTotalMinor(1, 100))
})

test('C3.2 quote is server-priced, owned, revision-bound and revalidated', async () => {
  assert.equal(process.env.NODE_ENV, 'test', 'Only an isolated test database may be used')
  const app = buildApp()
  const userId = randomUUID()
  const otherId = randomUUID()
  const productId = randomUUID()
  const identity = newSessionIdentity()
  const token = mintAccess({ id: userId, email: `quote-${userId}@example.test` }, identity.sid)
  const headers = {
    'x-coffeo-api-key': process.env.INTERNAL_API_KEY,
    cookie: `accessToken=${token}`,
  }
  const inject = (method, url, payload, customHeaders = headers) =>
    app.inject({
      method,
      url,
      headers: customHeaders,
      ...(payload === undefined ? {} : { payload }),
    })
  const delivery = {
    method: 'np_warehouse',
    cityRef: 'synthetic-city',
    warehouseRef: 'synthetic-warehouse',
  }
  const quoteInput = { cartRevision: 1, delivery }
  try {
    await app.ready()
    await prisma.user.createMany({
      data: [
        { id: userId, email: `quote-${userId}@example.test`, passwordHash: 'synthetic-hash' },
        { id: otherId, email: `quote-${otherId}@example.test`, passwordHash: 'synthetic-hash' },
      ],
    })
    await prisma.cart.create({ data: { userId: otherId } })
    const rawRefresh = mintRefresh({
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
        refreshToken: hashToken(rawRefresh),
        currentJti: identity.jti,
        currentIssuedAt: new Date(identity.issuedAt * 1000),
        expiresAt: new Date(identity.expiresAt * 1000),
        signingKeyId,
      },
    })
    await prisma.product.create({
      data: {
        id: productId,
        name: 'Synthetic one-cent coffee',
        slug: `quote-${productId}`,
        category: 'Coffee',
        price: '0.01',
        currency: 'UAH',
        stockQuantity: 100,
      },
    })
    const added = await inject('POST', '/v1/cart/items', {
      productId,
      quantity: 99,
      expectedRevision: 0,
    })
    assert.equal(added.statusCode, 201, added.body)
    assert.equal(added.json().revision, 1)

    const fake = await inject('POST', '/v1/checkout/quotes', {
      ...quoteInput,
      priceMinor: 1,
      discountMinor: 99,
      currency: 'USD',
    })
    assert.equal(fake.statusCode, 400, fake.body)
    assert.equal(await prisma.checkoutQuote.count({ where: { userId } }), 0)
    const unknown = await inject('POST', '/v1/checkout/quotes', {
      cartRevision: 1,
      delivery: { ...delivery, warehouseRef: 'made-up' },
    })
    assert.equal(unknown.statusCode, 400)
    const stale = await inject('POST', '/v1/checkout/quotes', {
      ...quoteInput,
      cartRevision: 0,
    })
    assert.equal(stale.statusCode, 409)
    assert.equal(stale.json().error.code, 'CART_CHANGED')

    const created = await inject('POST', '/v1/checkout/quotes', quoteInput)
    assert.equal(created.statusCode, 201, created.body)
    const quote = quoteDTO.parse(created.json())
    assert.equal(quote.subtotalMinor, 99)
    assert.equal(quote.discountMinor, 0)
    assert.equal(quote.shippingMinor, 0)
    assert.equal(quote.totalMinor, 99)
    assert.equal(quote.deliveryChargeMode, 'recipient_pays_carrier')
    assert.equal(quote.carrierEstimateMinor, null)
    assert.equal(quote.items[0].unitPriceMinor, 1)
    assert.equal(quote.items[0].lineTotalMinor, 99)
    assert.equal((await prisma.product.findUnique({ where: { id: productId } })).stockQuantity, 100)
    assert.ok(new Date(quote.expiresAt).getTime() - Date.now() > 9 * 60 * 1000)
    const priorNodeEnv = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = 'production'
      await assert.rejects(new QuoteService(prisma).create(userId, quoteInput), {
        code: 'DELIVERY_UNAVAILABLE',
      })
    } finally {
      process.env.NODE_ENV = priorNodeEnv
    }
    assert.equal(await prisma.checkoutQuote.count({ where: { userId } }), 1)
    const persisted = await prisma.checkoutQuote.findUniqueOrThrow({ where: { id: quote.id } })
    assert.equal(persisted.pricingFingerprint.length, 64)
    assert.equal(persisted.totalMinor, 99n)
    await prisma.$transaction((tx) => assertQuoteCurrentInTransaction(tx, userId, quote.id))
    await assert.rejects(
      prisma.$transaction((tx) => assertQuoteCurrentInTransaction(tx, otherId, quote.id)),
      { code: 'QUOTE_NOT_FOUND' },
    )

    await prisma.product.update({ where: { id: productId }, data: { price: '0.02' } })
    await assert.rejects(
      prisma.$transaction((tx) => assertQuoteCurrentInTransaction(tx, userId, quote.id)),
      { code: 'QUOTE_CHANGED' },
    )
    await prisma.product.update({
      where: { id: productId },
      data: { price: '0.01', isActive: false },
    })
    await assert.rejects(
      prisma.$transaction((tx) => assertQuoteCurrentInTransaction(tx, userId, quote.id)),
      { code: 'QUOTE_CHANGED' },
    )
    await prisma.product.update({
      where: { id: productId },
      data: { isActive: true, stockQuantity: 98 },
    })
    await assert.rejects(
      prisma.$transaction((tx) => assertQuoteCurrentInTransaction(tx, userId, quote.id)),
      { code: 'OUT_OF_STOCK' },
    )
    await prisma.product.update({
      where: { id: productId },
      data: { stockQuantity: 100, price: '99999999.99' },
    })
    const huge = await inject('POST', '/v1/checkout/quotes', quoteInput)
    assert.equal(huge.statusCode, 422, huge.body)
    await prisma.checkoutQuote.update({
      where: { id: quote.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    await assert.rejects(
      prisma.$transaction((tx) => assertQuoteCurrentInTransaction(tx, userId, quote.id)),
      { code: 'QUOTE_EXPIRED' },
    )
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } })
    await prisma.product.deleteMany({ where: { id: productId } })
    await app.close()
    await prisma.$disconnect()
  }
})
