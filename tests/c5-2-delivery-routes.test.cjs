const assert = require('node:assert/strict')
const test = require('node:test')

process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = 'postgresql://fixture:fixture@localhost:5432/coffeo_c5_unit'
process.env.JWT_ACCESS_SECRET = 'fixture-access-secret-000000000000000000000'
process.env.JWT_REFRESH_SECRET = 'fixture-refresh-secret-0000000000000000000'
process.env.COOKIE_SECRET = 'fixture-cookie-secret-000000000000000000000'
process.env.INTERNAL_API_KEY = 'fixture-internal-key'
delete process.env.NOVA_POSHTA_API_KEY

const { buildApp } = require('../dist/app')

test('C5.2 typed delivery routes expose selectable fixtures without internal provider fields', async () => {
  const app = buildApp()
  try {
    const headers = { 'x-coffeo-api-key': 'fixture-internal-key' }
    const city = await app.inject({
      method: 'GET',
      url: '/v1/delivery/cities?query=Синтетичне',
      headers,
    })
    assert.equal(city.statusCode, 200, city.body)
    assert.equal(city.json().data[0].deliveryCityRef, 'synthetic-city')
    const warehouse = await app.inject({
      method: 'GET',
      url: '/v1/delivery/warehouses?cityRef=synthetic-city&method=np_warehouse',
      headers,
    })
    assert.equal(warehouse.statusCode, 200, warehouse.body)
    assert.deepEqual(warehouse.json().data, [
      {
        ref: 'synthetic-warehouse',
        cityRef: 'synthetic-city',
        cityLabel: 'Синтетичне місто',
        label: 'Синтетичне відділення',
        number: '1',
        shortAddress: null,
        kind: 'np_warehouse',
      },
    ])
    const forbiddenKind = await app.inject({
      method: 'GET',
      url: '/v1/delivery/warehouses?cityRef=synthetic-city&method=courier',
      headers,
    })
    assert.equal(forbiddenKind.statusCode, 400)
  } finally {
    await app.close()
  }
})
