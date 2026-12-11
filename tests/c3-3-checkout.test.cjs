const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { buildApp } = require('../dist/app')
const { prisma } = require('../dist/config/prisma')
const { checkoutReceiptDTO, checkoutCreateInput } = require('../dist/contracts/v1/schema')
const { CheckoutService } = require('../dist/modules/checkout/checkout.service')
const {
  mintAccess,
  mintRefresh,
  newSessionIdentity,
  signingKeyId,
} = require('../dist/modules/auth/session-tokens')
const { hashToken } = require('../dist/utils/hash-token')

test('C3.3 atomic checkout: replay, stock race, price conflict and rollback', async () => {
  assert.equal(process.env.NODE_ENV, 'test', 'Only an isolated test database may be used')
  const app = buildApp()
  const userIds = []
  const productIds = []
  const baseHeaders = { 'x-coffeo-api-key': process.env.INTERNAL_API_KEY }
  const delivery = {
    method: 'np_warehouse',
    cityRef: 'synthetic-city',
    warehouseRef: 'synthetic-warehouse',
  }
  const inject = (actor, method, url, payload, key) =>
    app.inject({
      method,
      url,
      headers: {
        ...baseHeaders,
        ...(actor ? { cookie: actor.cookie } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      ...(payload === undefined ? {} : { payload }),
    })
  const newUser = async () => {
    const id = randomUUID()
    const email = `checkout-${id}@example.test`
    const user = await prisma.user.create({ data: { id, email, passwordHash: 'synthetic-hash' } })
    userIds.push(id)
    const identity = newSessionIdentity()
    const rawRefresh = mintRefresh({
      userId: id,
      sid: identity.sid,
      jti: identity.jti,
      issuedAt: identity.issuedAt,
      expiresAt: identity.expiresAt,
      keyId: signingKeyId,
    })
    await prisma.session.create({
      data: {
        id: identity.sid,
        userId: id,
        refreshToken: hashToken(rawRefresh),
        currentJti: identity.jti,
        currentIssuedAt: new Date(identity.issuedAt * 1000),
        expiresAt: new Date(identity.expiresAt * 1000),
        signingKeyId,
      },
    })
    return { id, email, cookie: `accessToken=${mintAccess(user, identity.sid)}` }
  }
  const newProduct = async (price, stockQuantity) => {
    const id = randomUUID()
    productIds.push(id)
    await prisma.product.create({
      data: {
        id,
        name: `Synthetic checkout ${id}`,
        slug: `checkout-${id}`,
        category: 'Coffee',
        price,
        currency: 'UAH',
        stockQuantity,
        isActive: true,
      },
    })
    return id
  }
  const add = async (actor, productId, quantity, expectedRevision) => {
    const response = await inject(actor, 'POST', '/v1/cart/items', {
      productId,
      quantity,
      expectedRevision,
    })
    assert.equal(response.statusCode, 201, response.body)
    return response.json()
  }
  const quote = async (actor, cartRevision) => {
    const response = await inject(actor, 'POST', '/v1/checkout/quotes', {
      cartRevision,
      delivery,
    })
    assert.equal(response.statusCode, 201, response.body)
    return response.json()
  }
  const body = (quoteId, comment = '') => ({
    quoteId,
    contact: {
      firstName: 'Synthetic',
      lastName: 'Buyer',
      phone: '+380000000000',
      email: 'synthetic-buyer@example.test',
    },
    delivery,
    paymentMethod: 'cash_on_delivery',
    comment,
  })
  const checkout = (actor, quoteId, key, comment = '') =>
    inject(actor, 'POST', '/v1/orders', body(quoteId, comment), key)
  try {
    await app.ready()
    const [alice, bob, carol, dave] = await Promise.all([
      newUser(),
      newUser(),
      newUser(),
      newUser(),
    ])
    const [coffee, filter] = await Promise.all([newProduct('12.34', 5), newProduct('0.01', 5)])
    await add(alice, coffee, 2, 0)
    await add(alice, filter, 1, 1)
    const firstQuote = await quote(alice, 2)
    assert.equal(firstQuote.totalMinor, 2469)
    const key = randomUUID()
    const fakePrice = await inject(
      alice,
      'POST',
      '/v1/orders',
      {
        ...body(firstQuote.id),
        totalMinor: 1,
      },
      key,
    )
    assert.equal(fakePrice.statusCode, 400)
    const missingKey = await inject(alice, 'POST', '/v1/orders', body(firstQuote.id))
    assert.equal(missingKey.statusCode, 400)
    const results = await Promise.all([
      checkout(alice, firstQuote.id, key),
      checkout(alice, firstQuote.id, key),
    ])
    assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 201])
    const receipts = results.map((result) => checkoutReceiptDTO.parse(result.json()))
    assert.equal(receipts[0].orderId, receipts[1].orderId)
    assert.equal(receipts[0].orderNumber, receipts[1].orderNumber)
    assert.equal(receipts[0].totalMinor, 2469)
    assert.equal(
      results.filter((result) => result.headers['idempotency-replayed'] === 'true').length,
      1,
    )
    const orderId = receipts[0].orderId
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: true, payment: true, shippingAddress: true },
    })
    assert.equal(order.inventoryState, 'Reserved')
    assert.equal(order.status, 'Pending')
    assert.equal(order.payment.method, 'Cash')
    assert.equal(order.payment.status, 'Pending')
    assert.equal(order.shippingAddress.cityRef, delivery.cityRef)
    assert.equal(order.items.length, 2)
    assert.ok(order.items.every((item) => item.sourceProductId && item.currency === 'UAH'))
    assert.equal(await prisma.checkoutRequest.count({ where: { orderId } }), 1)
    assert.equal(await prisma.orderEvent.count({ where: { orderId, action: 'created' } }), 1)
    assert.equal(await prisma.stockMovement.count({ where: { orderId, kind: 'Reserve' } }), 2)
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: coffee } })).stockQuantity,
      3,
    )
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: filter } })).stockQuantity,
      4,
    )
    assert.equal(await prisma.cartItem.count({ where: { userId: alice.id } }), 0)
    assert.equal((await prisma.cart.findUniqueOrThrow({ where: { userId: alice.id } })).revision, 3)
    const history = await inject(alice, 'GET', '/orders')
    assert.equal(history.statusCode, 200, history.body)
    assert.equal(history.json()[0].id, orderId)
    assert.equal(history.json()[0].currency, 'UAH')
    assert.equal(history.json()[0].totalAmount, 24.69)

    const recovered = await inject(alice, 'GET', `/v1/checkout/requests/${key}`)
    assert.equal(recovered.statusCode, 200, recovered.body)
    assert.deepEqual(recovered.json(), receipts[0])
    const foreign = await inject(bob, 'GET', `/v1/checkout/requests/${key}`)
    assert.equal(foreign.statusCode, 404)
    const changedKey = await checkout(alice, firstQuote.id, key, 'Different comment')
    assert.equal(changedKey.statusCode, 409)
    assert.equal(changedKey.json().error.code, 'IDEMPOTENCY_CONFLICT')
    const secondKey = await checkout(alice, firstQuote.id, randomUUID())
    assert.equal(secondKey.statusCode, 409)
    assert.equal(await prisma.order.count({ where: { userId: alice.id } }), 1)

    const last = await newProduct('3.00', 1)
    await add(alice, last, 1, 3)
    await add(bob, last, 1, 0)
    const [aliceQuote, bobQuote] = await Promise.all([quote(alice, 4), quote(bob, 1)])
    const stockRace = await Promise.all([
      checkout(alice, aliceQuote.id, randomUUID()),
      checkout(bob, bobQuote.id, randomUUID()),
    ])
    assert.deepEqual(stockRace.map((result) => result.statusCode).sort(), [201, 409])
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: last } })).stockQuantity, 0)
    assert.equal(
      await prisma.stockMovement.count({ where: { productId: last, kind: 'Reserve' } }),
      1,
    )
    const loser = stockRace[0].statusCode === 409 ? alice : bob
    assert.equal(await prisma.cartItem.count({ where: { userId: loser.id } }), 1)

    const changing = await newProduct('4.00', 2)
    await add(carol, changing, 1, 0)
    const changingQuote = await quote(carol, 1)
    await prisma.product.update({ where: { id: changing }, data: { price: '5.00' } })
    const priceConflict = await checkout(carol, changingQuote.id, randomUUID())
    assert.equal(priceConflict.statusCode, 409, priceConflict.body)
    assert.equal(priceConflict.json().error.code, 'QUOTE_CHANGED')
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: changing } })).stockQuantity,
      2,
    )
    assert.equal(await prisma.cartItem.count({ where: { userId: carol.id } }), 1)

    const rolling = await newProduct('6.00', 2)
    await add(dave, rolling, 1, 0)
    const rollingQuote = await quote(dave, 1)
    const faultService = new CheckoutService(prisma, {
      afterStockWrite: async () => {
        throw new Error('synthetic fault before commit')
      },
    })
    await assert.rejects(
      faultService.create(
        dave.id,
        dave.email,
        checkoutCreateInput.parse(body(rollingQuote.id)),
        randomUUID(),
      ),
      /synthetic fault before commit/,
    )
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: rolling } })).stockQuantity,
      2,
    )
    assert.equal(await prisma.order.count({ where: { userId: dave.id } }), 0)
    assert.equal(await prisma.stockMovement.count({ where: { productId: rolling } }), 0)
    assert.equal(await prisma.cartItem.count({ where: { userId: dave.id } }), 1)
    assert.equal((await prisma.cart.findUniqueOrThrow({ where: { userId: dave.id } })).revision, 1)

    const [eve, frank] = await Promise.all([newUser(), newUser()])
    await add(eve, rolling, 1, 0)
    const eveQuote = await quote(eve, 1)
    const separateKeys = await Promise.all([
      checkout(eve, eveQuote.id, randomUUID()),
      checkout(eve, eveQuote.id, randomUUID()),
    ])
    assert.deepEqual(separateKeys.map((result) => result.statusCode).sort(), [201, 409])
    assert.equal(await prisma.order.count({ where: { userId: eve.id } }), 1)
    assert.equal(
      await prisma.stockMovement.count({ where: { productId: rolling, kind: 'Reserve' } }),
      1,
    )

    const extra = await newProduct('2.00', 2)
    await add(frank, rolling, 1, 0)
    const frankQuote = await quote(frank, 1)
    const [checkoutRace, addRace] = await Promise.all([
      checkout(frank, frankQuote.id, randomUUID()),
      add(frank, extra, 1, 1).catch((error) => error),
    ])
    // The cart lock decides which operation wins; a successful add must survive a rejected checkout.
    if (checkoutRace.statusCode === 201) {
      assert.ok(addRace instanceof Error)
      assert.equal(await prisma.cartItem.count({ where: { userId: frank.id } }), 0)
    } else {
      assert.equal(checkoutRace.statusCode, 409)
      assert.ok(!(addRace instanceof Error))
      assert.equal(await prisma.cartItem.count({ where: { userId: frank.id } }), 2)
    }

    const grace = await newUser()
    const busyProduct = await newProduct('7.00', 1)
    await add(grace, busyProduct, 1, 0)
    const busyQuote = await quote(grace, 1)
    let unlockCart
    let signalLocked
    const locked = new Promise((resolve) => {
      signalLocked = resolve
    })
    const released = new Promise((resolve) => {
      unlockCart = resolve
    })
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "carts" WHERE "userId" = ${grace.id}::uuid FOR UPDATE`
        signalLocked()
        await released
      },
      { timeout: 5000 },
    )
    await locked
    const busyKey = randomUUID()
    const blocked = await checkout(grace, busyQuote.id, busyKey)
    unlockCart()
    await holder
    assert.equal(blocked.statusCode, 503, blocked.body)
    assert.equal(blocked.json().error.code, 'CHECKOUT_BUSY')
    const retried = await checkout(grace, busyQuote.id, busyKey)
    assert.equal(retried.statusCode, 201, retried.body)
    assert.equal(
      (await prisma.product.findUniqueOrThrow({ where: { id: busyProduct } })).stockQuantity,
      0,
    )
  } finally {
    const orders = await prisma.order.findMany({
      where: { userId: { in: userIds } },
      select: { id: true },
    })
    const orderIds = orders.map((order) => order.id)
    await prisma.checkoutRequest.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } })
    await prisma.stockMovement.deleteMany({ where: { productId: { in: productIds } } })
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.product.deleteMany({ where: { id: { in: productIds } } })
    await app.close()
    await prisma.$disconnect()
  }
})
