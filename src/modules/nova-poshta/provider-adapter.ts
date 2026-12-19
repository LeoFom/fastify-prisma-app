import { z } from 'zod'
import { DomainError } from '../../shared/http/errors'

const PROVIDER_URL = 'https://api.novaposhta.ua/v2.0/json/'
const TIMEOUT_MS = 5_000

const nonempty = z.string().trim().min(1).max(500)
const envelope = z.object({
  success: z.boolean(),
  data: z.array(z.unknown()),
  errors: z.array(z.unknown()).optional(),
  warnings: z.array(z.unknown()).optional(),
})
const settlement = z.object({
  Ref: nonempty,
  DeliveryCity: nonempty.nullish(),
  MainDescription: nonempty,
  Present: nonempty,
  Area: z.string().nullish(),
  Region: z.string().nullish(),
})
const settlementData = z.object({ Addresses: z.array(settlement).max(100) })
const warehouse = z.object({
  Ref: nonempty,
  CityRef: nonempty,
  CityDescription: nonempty,
  Description: nonempty,
  Number: nonempty,
  ShortAddress: z.string().nullish(),
  CategoryOfWarehouse: z.string().nullish(),
  TypeOfWarehouse: z.string().nullish(),
  WarehouseStatus: z.string().nullish(),
  DenyToSelect: z.string().nullish(),
})

export type ProviderCity = {
  settlementRef: string
  deliveryCityRef: string | null
  label: string
  area: string | null
  region: string | null
}

export type ProviderWarehouse = {
  ref: string
  cityRef: string
  cityLabel: string
  label: string
  number: string
  shortAddress: string | null
  categoryOfWarehouse: string | null
  typeOfWarehouseRef: string | null
  kind: 'np_warehouse' | 'np_postomat' | null
  selectable: boolean
}

function unavailable() {
  return new DomainError(
    503,
    'DELIVERY_PROVIDER_UNAVAILABLE',
    'Delivery service temporarily unavailable',
  )
}

function invalidResponse() {
  return new DomainError(
    502,
    'DELIVERY_PROVIDER_INVALID_RESPONSE',
    'Delivery service returned an invalid response',
  )
}

export class NovaPoshtaProviderAdapter {
  constructor(
    private readonly apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    if (!apiKey.trim()) throw new Error('Nova Poshta API key is required')
  }

  async searchSettlements(query: string): Promise<ProviderCity[]> {
    const value = nonempty.min(2).max(100).parse(query)
    const data = await this.request('AddressGeneral', 'searchSettlements', {
      CityName: value,
      Limit: 20,
      Page: 1,
    })
    const parsed = z.array(settlementData).max(1).safeParse(data)
    if (!parsed.success) throw invalidResponse()
    return (parsed.data[0]?.Addresses ?? []).map((row) => ({
      settlementRef: row.Ref,
      deliveryCityRef: row.DeliveryCity ?? null,
      label: row.Present,
      area: row.Area ?? null,
      region: row.Region ?? null,
    }))
  }

  async getWarehouses(cityRef: string): Promise<ProviderWarehouse[]> {
    const ref = nonempty.max(100).parse(cityRef)
    const data = await this.request('AddressGeneral', 'getWarehouses', { CityRef: ref })
    const parsed = z.array(warehouse).max(20_000).safeParse(data)
    if (!parsed.success || parsed.data.some((row) => row.CityRef !== ref)) throw invalidResponse()
    return parsed.data.map((row) => {
      const kind =
        row.CategoryOfWarehouse === 'Branch'
          ? 'np_warehouse'
          : row.CategoryOfWarehouse === 'Postomat'
            ? 'np_postomat'
            : null
      return {
        ref: row.Ref,
        cityRef: row.CityRef,
        cityLabel: row.CityDescription,
        label: row.Description,
        number: row.Number,
        shortAddress: row.ShortAddress ?? null,
        categoryOfWarehouse: row.CategoryOfWarehouse ?? null,
        typeOfWarehouseRef: row.TypeOfWarehouse ?? null,
        kind,
        selectable: kind !== null && row.WarehouseStatus === 'Working' && row.DenyToSelect === '0',
      }
    })
  }

  private async request(modelName: string, calledMethod: string, methodProperties: object) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response
      try {
        response = await this.fetcher(PROVIDER_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            apiKey: this.apiKey,
            modelName,
            calledMethod,
            methodProperties,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      } catch {
        if (attempt === 0) continue
        throw unavailable()
      }
      if (response.status >= 500 && attempt === 0) continue
      if (!response.ok) throw unavailable()
      let body: unknown
      try {
        body = await response.json()
      } catch {
        throw invalidResponse()
      }
      const parsed = envelope.safeParse(body)
      if (!parsed.success) throw invalidResponse()
      if (
        !parsed.data.success ||
        (parsed.data.errors?.length ?? 0) > 0 ||
        (parsed.data.warnings?.length ?? 0) > 0
      )
        throw new DomainError(
          502,
          'DELIVERY_PROVIDER_REJECTED',
          'Delivery service rejected the lookup',
        )
      return parsed.data.data
    }
    throw unavailable()
  }
}
