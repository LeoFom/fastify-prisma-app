const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { buildApp } = require('../dist/app')
const { prisma } = require('../dist/config/prisma')
const { productsResponse } = require('../dist/contracts/v1/schema')
const {
  mintAccess,
  mintRefresh,
  newSessionIdentity,
  signingKeyId,
} = require('../dist/modules/auth/session-tokens')
const { hashToken } = require('../dist/utils/hash-token')

test('C2.3 public and admin lists filter in SQL with bounded stable pages', async () => {
  assert.equal(process.env.NODE_ENV, 'test')
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert.equal(db.hostname, 'localhost')
  assert.equal(db.pathname, '/coffeo')
  const suffix = randomUUID().slice(0, 8)
  const app = buildApp()
  const ids = []
  let userId
  try {
    const admin = await prisma.user.create({
      data: {
        email: `c23-${randomUUID()}@example.test`,
        passwordHash: 'synthetic-hash',
        role: 'Admin',
      },
    })
    userId = admin.id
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
    const cookie = `accessToken=${mintAccess(admin, identity.sid)}`
    const key = process.env.INTERNAL_API_KEY
    const create = async (name, category, price, isActive, roast) => {
      const row = await prisma.product.create({
        data: {
          slug: `${name.toLowerCase().replaceAll(' ', '-')}-${suffix}`,
          name: `${name} ${suffix}`,
          category,
          price,
          currency: 'UAH',
          isActive,
          ...(roast ? { coffeeDetails: { create: { coffeeType: 'Beans', roast } } } : {}),
        },
      })
      ids.push(row.id)
      return row
    }
    await create('C23 Alpha', 'Coffee', '10.00', true, 'Medium')
    await create('C23 Beta', 'Coffee', '10.00', true, 'Medium')
    const archived = await create('C23 Gamma', 'Coffee', '30.00', false, 'Medium')
    await create('C23 Delta', 'Equipment', '5.00', true)
    const get = (url, useCookie = false) =>
      app.inject({
        method: 'GET',
        url,
        headers: { 'x-coffeo-api-key': key, ...(useCookie ? { cookie } : {}) },
      })
    const query = `q=C23%20&category=Coffee&roast=Medium&sort=name&pageSize=1`
    const first = await get(`/v1/products?${query}&page=1`)
    const second = await get(`/v1/products?${query}&page=2`)
    assert.equal(first.statusCode, 200, first.body)
    assert.equal(second.statusCode, 200, second.body)
    const page1 = productsResponse.parse(first.json())
    const page2 = productsResponse.parse(second.json())
    assert.equal(page1.page.total, 2)
    assert.equal(page1.data.length, 1)
    assert.equal(page2.data.length, 1)
    assert.notEqual(page1.data[0].id, page2.data[0].id)
    assert.equal(page1.data[0].name.startsWith('C23 Alpha'), true)
    assert.equal(page2.data[0].name.startsWith('C23 Beta'), true)
    assert.equal((await get(`/v1/products/${archived.id}`)).statusCode, 404)
    assert.equal((await get('/v1/products?pageSize=51')).statusCode, 400)
    assert.equal((await get('/v1/products?page=10001')).statusCode, 400)
    assert.equal((await get('/v1/products?status=all')).statusCode, 400)
    assert.equal((await get('/v1/admin/products')).statusCode, 401)
    const all = await get('/v1/admin/products?q=C23%20&sort=price_asc', true)
    assert.equal(all.statusCode, 200, all.body)
    const adminList = productsResponse.parse(all.json())
    assert.equal(adminList.page.total, 4)
    assert.equal(adminList.data[0].category, 'Equipment')
    const inactive = await get('/v1/admin/products?q=C23%20&status=inactive', true)
    assert.equal(inactive.statusCode, 200, inactive.body)
    assert.deepEqual(
      productsResponse.parse(inactive.json()).data.map((row) => row.id),
      [archived.id],
    )
    await prisma.user.update({ where: { id: userId }, data: { role: 'Customer' } })
    assert.equal((await get('/v1/admin/products', true)).statusCode, 403)
  } finally {
    await prisma.product.deleteMany({ where: { id: { in: ids } } })
    if (userId) await prisma.user.deleteMany({ where: { id: userId } })
    await app.close()
    await prisma.$disconnect()
  }
})
