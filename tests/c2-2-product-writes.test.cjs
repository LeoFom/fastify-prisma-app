const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { buildApp } = require('../dist/app')
const { prisma } = require('../dist/config/prisma')
const {
  productCreateInput,
  productPatchInput,
  productResponse,
} = require('../dist/contracts/v1/schema')
const { ProductWriteRepository } = require('../dist/modules/product/product-write.repository')
const {
  mintAccess,
  mintRefresh,
  newSessionIdentity,
  signingKeyId,
} = require('../dist/modules/auth/session-tokens')
const { hashToken } = require('../dist/utils/hash-token')

function sampleProduct(suffix) {
  return {
    name: 'Synthetic highland coffee',
    sku: `SYN-${suffix}`,
    category: 'Coffee',
    priceMinor: 34500,
    currency: 'UAH',
    isActive: true,
    initialStockQuantity: 2,
    coffeeDetails: {
      coffeeType: 'Beans',
      roast: 'Medium',
      originCountry: 'Synthetic origin',
      processingMethod: 'Natural',
      variety: 'Synthetic variety',
      altitudeMin: 1800,
      altitudeMax: 2100,
      scaScore: '100.00',
      weightGrams: 250,
      flavorNotes: [`synthetic-note-${suffix}`],
    },
  }
}

test('C2.2 strict product writes reject unknown stock, wrong category and unsafe prices', () => {
  const base = sampleProduct('unit')
  assert.equal(productCreateInput.safeParse(base).success, true)
  assert.equal(productCreateInput.safeParse({ ...base, currency: 'USD' }).success, false)
  assert.equal(productCreateInput.safeParse({ ...base, category: 'Equipment' }).success, false)
  assert.equal(productCreateInput.safeParse({ ...base, coffeeDetails: null }).success, false)
  assert.equal(
    productPatchInput.safeParse({ expectedRevision: 0, stockQuantity: 10 }).success,
    false,
  )
  assert.equal(productPatchInput.safeParse({ expectedRevision: 0 }).success, false)
  assert.equal(productPatchInput.safeParse({ expectedRevision: 0, name: 'Changed' }).success, true)
  assert.equal(productCreateInput.safeParse({ ...base, priceMinor: 10.5 }).success, false)
  assert.equal(
    productCreateInput.safeParse({ ...base, coffeeDetails: { ...base.coffeeDetails, acidity: 7 } })
      .success,
    false,
  )
})

test('C2.2 admin create, nested patch, conflict, slug retry and rollback', async () => {
  assert.equal(process.env.NODE_ENV, 'test')
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert.equal(db.hostname, 'localhost', 'Only disposable local PostgreSQL is allowed')
  assert.equal(db.pathname, '/coffeo', 'Only the CI database is allowed')
  const suffix = randomUUID().slice(0, 8)
  const email = `c22-${randomUUID()}@example.test`
  const app = buildApp()
  const ids = []
  const noteNames = [`synthetic-note-${suffix}`, `synthetic-updated-${suffix}`]
  const apiKey = process.env.INTERNAL_API_KEY
  let userId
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
    const accessToken = mintAccess(user, identity.sid)
    const authorized = { 'x-coffeo-api-key': apiKey, cookie: `accessToken=${accessToken}` }
    const inject = (method, url, payload, headers = authorized) =>
      app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) })
    const base = sampleProduct(suffix)

    const unauthorized = await inject('POST', '/v1/admin/products', base, {
      'x-coffeo-api-key': apiKey,
    })
    assert.equal(unauthorized.statusCode, 401)
    const badImage = await inject('POST', '/v1/admin/products', {
      ...base,
      imageUrl: 'https://unapproved.example.test/coffee.webp',
    })
    assert.equal(badImage.statusCode, 400)

    const created = await inject('POST', '/v1/admin/products', base)
    assert.equal(created.statusCode, 201, created.body)
    const first = productResponse.parse(created.json()).data
    ids.push(first.id)
    assert.equal(first.sku, base.sku.toUpperCase())
    assert.equal(first.priceMinor, 34500)
    assert.equal(first.currency, 'UAH')
    assert.equal(first.revision, 0)
    assert.equal(first.coffeeDetails.scaScore, '100.00')
    assert.equal(first.coffeeDetails.weightGrams, 250)
    assert.deepEqual(first.coffeeDetails.flavorNotes, [noteNames[0]])

    const duplicateSku = await inject('POST', '/v1/admin/products', base)
    assert.equal(duplicateSku.statusCode, 409)
    assert.equal(duplicateSku.json().error.code, 'SKU_CONFLICT')
    assert.equal(await prisma.product.count({ where: { sku: base.sku.toUpperCase() } }), 1)

    const second = await inject('POST', '/v1/admin/products', {
      ...base,
      sku: `SYN-SECOND-${suffix}`,
    })
    assert.equal(second.statusCode, 201, second.body)
    const secondData = productResponse.parse(second.json()).data
    ids.push(secondData.id)
    assert.notEqual(secondData.slug, first.slug)
    const duplicatePatchSku = await inject('PATCH', `/v1/admin/products/${secondData.id}`, {
      expectedRevision: 0,
      sku: base.sku,
    })
    assert.equal(duplicatePatchSku.statusCode, 409)
    assert.equal(duplicatePatchSku.json().error.code, 'SKU_CONFLICT')

    const badPercent = await inject('PATCH', `/v1/admin/products/${first.id}`, {
      expectedRevision: 0,
      coffeeDetails: { arabicaPercent: 70, robustaPercent: 20 },
    })
    assert.equal(badPercent.statusCode, 400)
    const badStock = await inject('PATCH', `/v1/admin/products/${first.id}`, {
      expectedRevision: 0,
      stockQuantity: 999,
    })
    assert.equal(badStock.statusCode, 400)

    const changed = await inject('PATCH', `/v1/admin/products/${first.id}`, {
      expectedRevision: 0,
      name: 'Updated synthetic coffee',
      coffeeDetails: { roast: 'Dark', flavorNotes: [noteNames[1]], altitudeMax: 2200 },
    })
    assert.equal(changed.statusCode, 200, changed.body)
    const updated = productResponse.parse(changed.json()).data
    assert.equal(updated.revision, 1)
    assert.equal(updated.coffeeDetails.roast, 'Dark')
    assert.equal(updated.coffeeDetails.altitudeMin, 1800)
    assert.equal(updated.coffeeDetails.altitudeMax, 2200)
    assert.deepEqual(updated.coffeeDetails.flavorNotes, [noteNames[1]])

    const stale = await inject('PATCH', `/v1/admin/products/${first.id}`, {
      expectedRevision: 0,
      name: 'Stale overwrite',
    })
    assert.equal(stale.statusCode, 409)
    assert.equal(stale.json().error.code, 'REVISION_CONFLICT')
    const concurrent = await Promise.all([
      inject('PATCH', `/v1/admin/products/${first.id}`, {
        expectedRevision: 1,
        name: 'Concurrent A',
      }),
      inject('PATCH', `/v1/admin/products/${first.id}`, {
        expectedRevision: 1,
        name: 'Concurrent B',
      }),
    ])
    assert.deepEqual(concurrent.map((response) => response.statusCode).sort(), [200, 409])

    const beforeRollback = await prisma.product.findUniqueOrThrow({ where: { id: first.id } })
    const repository = new ProductWriteRepository()
    await assert.rejects(
      repository.patch(first.id, beforeRollback.revision, () => ({
        product: { name: 'Must roll back' },
        coffee: { action: 'update', data: { scaScore: '999999.00' } },
      })),
    )
    const afterRollback = await prisma.product.findUniqueOrThrow({ where: { id: first.id } })
    assert.equal(afterRollback.name, beforeRollback.name)
    assert.equal(afterRollback.revision, beforeRollback.revision)

    const implicitRemoval = await inject('PATCH', `/v1/admin/products/${first.id}`, {
      expectedRevision: afterRollback.revision,
      category: 'Equipment',
    })
    assert.equal(implicitRemoval.statusCode, 400)
    const explicitRemoval = await inject('PATCH', `/v1/admin/products/${first.id}`, {
      expectedRevision: afterRollback.revision,
      category: 'Equipment',
      coffeeDetails: null,
    })
    assert.equal(explicitRemoval.statusCode, 200, explicitRemoval.body)
    assert.equal(explicitRemoval.json().data.coffeeDetails, null)

    const legacy = await inject('PATCH', `/products/${first.id}`, { name: 'Legacy bypass' })
    assert.equal(legacy.statusCode, 501)
    const persisted = await prisma.product.findUniqueOrThrow({ where: { id: first.id } })
    assert.equal(persisted.name, afterRollback.name)
  } finally {
    await prisma.stockMovement.deleteMany({ where: { productId: { in: ids } } })
    await prisma.product.deleteMany({ where: { id: { in: ids } } })
    await prisma.flavorNote.deleteMany({ where: { name: { in: noteNames } } })
    if (userId) await prisma.user.deleteMany({ where: { id: userId } })
    await app.close()
    await prisma.$disconnect()
  }
})
