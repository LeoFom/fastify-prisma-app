const assert = require('node:assert/strict')
const test = require('node:test')
const { NovaPoshtaProviderAdapter } = require('../dist/modules/nova-poshta/provider-adapter')
const Response = globalThis.Response

const key = 'synthetic-provider-key'
const cityRef = 'city-ref-fixture'
const reply = (data, success = true) => Response.json({ success, data, errors: [], warnings: [] })

test('C5.1 normalizes settlement and warehouse fixtures without returning raw provider fields', async () => {
  const calls = []
  const fetcher = async (url, options) => {
    assert.equal(url, 'https://api.novaposhta.ua/v2.0/json/')
    assert.equal(options.method, 'POST')
    assert.equal(options.signal.aborted, false)
    const body = JSON.parse(options.body)
    calls.push(body)
    if (body.calledMethod === 'searchSettlements')
      return reply([
        {
          Addresses: [
            {
              Ref: 'settlement-ref-fixture',
              DeliveryCity: cityRef,
              MainDescription: 'Синтетичне місто',
              Present: 'м. Синтетичне місто',
              Area: 'Синтетична область',
              Region: '',
              UnusedProviderField: 'not exposed',
            },
          ],
        },
      ])
    return reply([
      {
        Ref: 'warehouse-ref-fixture',
        CityRef: cityRef,
        CityDescription: 'Синтетичне місто',
        Description: 'Відділення №1',
        Number: '1',
        ShortAddress: 'Синтетична адреса',
        CategoryOfWarehouse: 'Branch',
        TypeOfWarehouse: 'type-ref-fixture',
        WarehouseStatus: 'Working',
        DenyToSelect: '0',
        UnusedProviderField: 'not exposed',
      },
    ])
  }
  const adapter = new NovaPoshtaProviderAdapter(key, fetcher)
  assert.deepEqual(await adapter.searchSettlements('Синтетичне'), [
    {
      settlementRef: 'settlement-ref-fixture',
      deliveryCityRef: cityRef,
      label: 'м. Синтетичне місто',
      area: 'Синтетична область',
      region: '',
    },
  ])
  assert.deepEqual(await adapter.getWarehouses(cityRef), [
    {
      ref: 'warehouse-ref-fixture',
      cityRef,
      cityLabel: 'Синтетичне місто',
      label: 'Відділення №1',
      number: '1',
      shortAddress: 'Синтетична адреса',
      categoryOfWarehouse: 'Branch',
      typeOfWarehouseRef: 'type-ref-fixture',
      kind: 'np_warehouse',
      selectable: true,
    },
  ])
  assert.deepEqual(
    calls.map((body) => [body.modelName, body.calledMethod]),
    [
      ['AddressGeneral', 'searchSettlements'],
      ['AddressGeneral', 'getWarehouses'],
    ],
  )
  assert.equal(calls[0].methodProperties.CityName, 'Синтетичне')
  assert.equal(calls[1].methodProperties.CityRef, cityRef)
})

test('C5.1 classifies only confirmed categories and fails closed for unavailable locations', async () => {
  const rows = ['Postomat', 'DropOff', 'Branch', 'Branch'].map((category, index) => ({
    Ref: `warehouse-${index}`,
    CityRef: cityRef,
    CityDescription: 'Синтетичне місто',
    Description: `Синтетичне місце ${index}`,
    Number: String(index + 1),
    CategoryOfWarehouse: category,
    WarehouseStatus: index === 2 ? 'Closed' : 'Working',
    DenyToSelect: index === 3 ? '1' : '0',
  }))
  const adapter = new NovaPoshtaProviderAdapter(key, async () => reply(rows))
  const warehouses = await adapter.getWarehouses(cityRef)
  assert.deepEqual(
    warehouses.map(({ kind, selectable }) => ({ kind, selectable })),
    [
      { kind: 'np_postomat', selectable: true },
      { kind: null, selectable: false },
      { kind: 'np_warehouse', selectable: false },
      { kind: 'np_warehouse', selectable: false },
    ],
  )
})

test('C5.1 never treats provider errors or malformed data as an empty result', async () => {
  let count = 0
  const rejected = new NovaPoshtaProviderAdapter(key, async () => {
    count++
    return reply([], false)
  })
  await assert.rejects(rejected.searchSettlements('Київ'), (error) => {
    assert.equal(error.code, 'DELIVERY_PROVIDER_REJECTED')
    assert.equal(error.statusCode, 502)
    return true
  })
  assert.equal(count, 1)

  const warning = new NovaPoshtaProviderAdapter(key, async () =>
    Response.json({ success: true, data: [], errors: [], warnings: ['synthetic warning'] }),
  )
  await assert.rejects(warning.getWarehouses(cityRef), { code: 'DELIVERY_PROVIDER_REJECTED' })

  const malformed = new NovaPoshtaProviderAdapter(key, async () => reply([{ Addresses: [{}] }]))
  await assert.rejects(malformed.searchSettlements('Київ'), {
    code: 'DELIVERY_PROVIDER_INVALID_RESPONSE',
  })

  const wrongCity = new NovaPoshtaProviderAdapter(key, async () =>
    reply([{ Ref: 'warehouse', CityRef: 'other-city', Description: 'x', Number: '1' }]),
  )
  await assert.rejects(wrongCity.getWarehouses(cityRef), {
    code: 'DELIVERY_PROVIDER_INVALID_RESPONSE',
  })

  const invalidJson = new NovaPoshtaProviderAdapter(
    key,
    async () => new Response('{', { status: 200, headers: { 'content-type': 'application/json' } }),
  )
  await assert.rejects(invalidJson.getWarehouses(cityRef), {
    code: 'DELIVERY_PROVIDER_INVALID_RESPONSE',
  })
})

test('C5.1 retries one network or 5xx failure, but not a business or 4xx response', async () => {
  let calls = 0
  const network = new NovaPoshtaProviderAdapter(key, async () => {
    calls++
    if (calls === 1) throw new Error('synthetic connection reset')
    return reply([])
  })
  assert.deepEqual(await network.getWarehouses(cityRef), [])
  assert.equal(calls, 2)

  calls = 0
  const server = new NovaPoshtaProviderAdapter(key, async () => {
    calls++
    return calls === 1 ? new Response(null, { status: 503 }) : reply([])
  })
  assert.deepEqual(await server.getWarehouses(cityRef), [])
  assert.equal(calls, 2)

  calls = 0
  const limited = new NovaPoshtaProviderAdapter(key, async () => {
    calls++
    return new Response(null, { status: 429 })
  })
  await assert.rejects(limited.getWarehouses(cityRef), { code: 'DELIVERY_PROVIDER_UNAVAILABLE' })
  assert.equal(calls, 1)

  calls = 0
  const down = new NovaPoshtaProviderAdapter(key, async () => {
    calls++
    throw new Error('synthetic timeout')
  })
  await assert.rejects(down.getWarehouses(cityRef), { code: 'DELIVERY_PROVIDER_UNAVAILABLE' })
  assert.equal(calls, 2)
})

test('C5.1 validates lookup inputs before any provider request', async () => {
  let calls = 0
  const adapter = new NovaPoshtaProviderAdapter(key, async () => {
    calls++
    return reply([])
  })
  await assert.rejects(adapter.searchSettlements('x'))
  await assert.rejects(adapter.getWarehouses(''))
  assert.equal(calls, 0)
  assert.throws(() => new NovaPoshtaProviderAdapter('   '))
})
