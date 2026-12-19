const assert = require('node:assert/strict')
const test = require('node:test')
const { DeliveryLookupService } = require('../dist/modules/nova-poshta/delivery-lookup.service')

const cityRef = 'synthetic-city-ref'
const rows = [
  {
    ref: 'branch-ref',
    cityRef,
    cityLabel: 'Синтетичне місто',
    label: 'Відділення №1',
    number: '1',
    shortAddress: 'Синтетична вулиця',
    kind: 'np_warehouse',
    selectable: true,
  },
  {
    ref: 'postomat-ref',
    cityRef,
    cityLabel: 'Синтетичне місто',
    label: 'Поштомат №2',
    number: '2',
    shortAddress: null,
    kind: 'np_postomat',
    selectable: true,
  },
  {
    ref: 'dropoff-ref',
    cityRef,
    cityLabel: 'Синтетичне місто',
    label: 'DropOff',
    number: '3',
    shortAddress: null,
    kind: null,
    selectable: false,
  },
]

test('C5.2 validates city, location and kind from provider data', async () => {
  const lookup = new DeliveryLookupService({
    searchSettlements: async () => [],
    getWarehouses: async () => rows,
  })
  assert.deepEqual(
    await lookup.validate({ method: 'np_warehouse', cityRef, warehouseRef: 'branch-ref' }),
    {
      method: 'np_warehouse',
      cityRef,
      warehouseRef: 'branch-ref',
      cityLabel: 'Синтетичне місто',
      warehouseLabel: 'Відділення №1',
    },
  )
  await assert.rejects(
    lookup.validate({ method: 'np_postomat', cityRef, warehouseRef: 'branch-ref' }),
    {
      code: 'INVALID_DELIVERY_REF',
    },
  )
  await assert.rejects(
    lookup.validate({ method: 'np_warehouse', cityRef, warehouseRef: 'dropoff-ref' }),
    {
      code: 'INVALID_DELIVERY_REF',
    },
  )
  assert.deepEqual(
    (await lookup.listWarehouses(cityRef, 'np_postomat')).map((row) => row.ref),
    ['postomat-ref'],
  )
})

test('C5.2 keeps only fresh bounded data and reports provider outage', async () => {
  const originalNow = Date.now
  let now = originalNow()
  let requests = 0
  const lookup = new DeliveryLookupService({
    searchSettlements: async () => [],
    getWarehouses: async () => {
      requests++
      if (requests > 1)
        throw Object.assign(new Error('synthetic outage'), {
          code: 'DELIVERY_PROVIDER_UNAVAILABLE',
        })
      return rows
    },
  })
  try {
    Date.now = () => now
    await lookup.validate({ method: 'np_warehouse', cityRef, warehouseRef: 'branch-ref' })
    await lookup.validate({ method: 'np_warehouse', cityRef, warehouseRef: 'branch-ref' })
    assert.equal(requests, 1)
    now += 60 * 60 * 1000 + 1
    await assert.rejects(
      lookup.validate({ method: 'np_warehouse', cityRef, warehouseRef: 'branch-ref' }),
      {
        code: 'DELIVERY_PROVIDER_UNAVAILABLE',
      },
    )
    assert.equal(requests, 2)
  } finally {
    Date.now = originalNow
  }
})
