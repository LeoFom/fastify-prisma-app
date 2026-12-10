const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { buildApp } = require('../dist/app')
const { prisma } = require('../dist/config/prisma')

test('deployment flow: health, proxy guard, auth, admin, revision cart and logout', async () => {
  assert.equal(process.env.NODE_ENV, 'test', 'Use only an isolated test database')
  const app = buildApp()
  const key = process.env.INTERNAL_API_KEY
  const headers = { 'x-coffeo-api-key': key }
  const suffix = randomUUID()
  const emailA = `deployment-a-${suffix}@example.test`
  const emailB = `deployment-b-${suffix}@example.test`
  const password = 'Synthetic-test-password-123'
  const users = []
  let productId
  const inject = (method, url, cookie = '', payload) =>
    app.inject({ method, url, headers: { ...headers, cookie }, ...(payload ? { payload } : {}) })
  const cookie = (response) => {
    const values = response.headers['set-cookie']
    return (Array.isArray(values) ? values : [values])
      .filter(Boolean)
      .map((v) => String(v).split(';')[0])
      .join('; ')
  }
  try {
    assert.equal((await app.inject({ url: '/health/live' })).statusCode, 200)
    assert.equal((await app.inject({ url: '/health/ready' })).statusCode, 200)
    assert.equal((await app.inject({ url: '/products' })).statusCode, 401)
    assert.equal((await inject('GET', '/cart')).statusCode, 401)
    for (const email of [emailA, emailB]) {
      const response = await inject('POST', '/auth/register', '', { email, password })
      assert.equal(response.statusCode, 201, response.body)
      const user = response.json()
      users.push(user.id)
      assert.equal(user.passwordHash, undefined)
      assert.equal(user.role, 'Customer')
    }
    const loginA = await inject('POST', '/auth/log-in', '', { email: emailA, password })
    const loginB = await inject('POST', '/auth/log-in', '', { email: emailB, password })
    assert.equal(loginA.statusCode, 200)
    assert.equal(loginB.statusCode, 200)
    const a = cookie(loginA),
      b = cookie(loginB)
    assert.ok(a.includes('accessToken='))
    assert.ok(a.includes('refreshToken='))
    assert.equal((await inject('GET', '/auth/me', a)).json().email, emailA)
    const product = {
      name: `Deployment fixture ${suffix}`,
      category: 'Equipment',
      priceMinor: 1000,
      currency: 'UAH',
      isActive: true,
      initialStockQuantity: 5,
    }
    assert.equal((await inject('POST', '/v1/admin/products', a, product)).statusCode, 403)
    await prisma.user.update({ where: { id: users[0] }, data: { role: 'Admin' } })
    assert.equal(
      (
        await inject('POST', '/products', a, {
          name: 'Legacy bypass',
          category: 'Equipment',
          price: 10,
        })
      ).statusCode,
      501,
    )
    const created = await inject('POST', '/v1/admin/products', a, product)
    assert.equal(created.statusCode, 201, created.body)
    productId = created.json().data.id
    assert.ok(productId)
    const cart = await inject('POST', '/v1/cart/items', a, {
      productId,
      quantity: 2,
      expectedRevision: 0,
    })
    assert.equal(cart.statusCode, 201, cart.body)
    assert.equal(cart.json().revision, 1)
    assert.equal(cart.json().items[0].unitPriceMinor, 1000)
    const itemId = cart.json().items[0].id
    const foreign = await inject('DELETE', `/v1/cart/items/${itemId}?expectedRevision=0`, b)
    assert.ok([403, 404].includes(foreign.statusCode), foreign.body)
    const stale = await inject('PATCH', `/v1/cart/items/${itemId}`, a, {
      quantity: 1,
      expectedRevision: 0,
    })
    assert.equal(stale.statusCode, 409, stale.body)
    assert.equal(stale.json().error.code, 'CART_REVISION_CONFLICT')
    assert.equal((await inject('GET', '/v1/cart', a)).json().items[0].quantity, 2)
    const race = await Promise.all([
      inject('PATCH', `/v1/cart/items/${itemId}`, a, { quantity: 3, expectedRevision: 1 }),
      inject('PATCH', `/v1/cart/items/${itemId}`, a, { quantity: 4, expectedRevision: 1 }),
    ])
    assert.deepEqual(race.map((response) => response.statusCode).sort(), [200, 409])
    assert.equal((await inject('GET', '/v1/cart', a)).json().revision, 2)
    const unsafeCheckout = await inject('POST', '/orders', a, {
      contact: {
        firstName: 'Synthetic',
        lastName: 'Fixture',
        phone: '+380000000000',
        email: emailA,
      },
      delivery: { method: 'courier', address: 'Synthetic test address' },
      payment: { method: 'cash_on_delivery' },
      comment: 'Synthetic test only',
    })
    assert.equal(unsafeCheckout.statusCode, 501)
    assert.equal((await inject('GET', '/v1/cart', a)).json().items.length, 1)
    const removed = await inject('DELETE', `/v1/cart/items/${itemId}?expectedRevision=2`, a)
    assert.equal(removed.statusCode, 200, removed.body)
    assert.equal(removed.json().revision, 3)
    assert.equal(removed.json().items.length, 0)
    const out = await inject('POST', '/auth/logout', a)
    assert.equal(out.statusCode, 200, out.body)
    assert.match(cookie(out), /accessToken=/)
    assert.equal((await inject('POST', '/auth/refresh', a)).statusCode, 401)
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    if (productId) {
      await prisma.stockMovement.deleteMany({ where: { productId } })
      await prisma.product.deleteMany({ where: { id: productId } })
    }
    await app.close()
    await prisma.$disconnect()
  }
})
