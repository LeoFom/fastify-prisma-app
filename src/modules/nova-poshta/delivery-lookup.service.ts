import { DomainError } from '../../shared/http/errors'
import {
  NovaPoshtaProviderAdapter,
  type ProviderCity,
  type ProviderWarehouse,
} from './provider-adapter'

type DeliveryInput = {
  method: 'np_warehouse' | 'np_postomat'
  cityRef: string
  warehouseRef: string
}
type Entry<T> = { value: T; expiresAt: number; weight: number }

// One process-local bounded cache. A restart or eviction only causes another safe lookup.
class BoundedCache<T> {
  private readonly entries = new Map<string, Entry<T>>()
  private weight = 0
  constructor(
    private readonly maxKeys: number,
    private readonly maxWeight: number,
  ) {}
  get(key: string): T | null {
    const entry = this.entries.get(key)
    if (!entry) return null
    this.entries.delete(key)
    this.weight -= entry.weight
    if (entry.expiresAt <= Date.now()) return null
    this.entries.set(key, entry)
    this.weight += entry.weight
    return entry.value
  }
  set(key: string, value: T, ttlMs: number, weight: number) {
    if (weight > this.maxWeight) return
    const previous = this.entries.get(key)
    if (previous) this.weight -= previous.weight
    this.entries.delete(key)
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs, weight })
    this.weight += weight
    while (this.entries.size > this.maxKeys || this.weight > this.maxWeight) {
      const oldest = this.entries.keys().next().value
      if (!oldest) break
      this.weight -= this.entries.get(oldest)!.weight
      this.entries.delete(oldest)
    }
  }
}

export class DeliveryLookupService {
  private readonly cities = new BoundedCache<ProviderCity[]>(500, 10_000)
  private readonly warehouses = new BoundedCache<ProviderWarehouse[]>(500, 20_000)
  constructor(private readonly provider?: NovaPoshtaProviderAdapter) {}

  private fixtureMode() {
    return process.env.NODE_ENV === 'test' && !this.provider && !process.env.NOVA_POSHTA_API_KEY
  }

  private adapter() {
    if (this.provider) return this.provider
    const key = process.env.NOVA_POSHTA_API_KEY
    if (!key) throw new DomainError(503, 'DELIVERY_UNAVAILABLE', 'Delivery lookup is unavailable')
    return new NovaPoshtaProviderAdapter(key)
  }

  async searchCities(query: string) {
    const normalized = query.trim().toLocaleLowerCase('uk-UA')
    if (normalized.length < 2 || normalized.length > 100)
      throw new DomainError(400, 'INVALID_CITY_QUERY', 'Enter at least two city characters')
    if (this.fixtureMode())
      return normalized.includes('синтетич')
        ? [
            {
              settlementRef: 'synthetic-settlement',
              deliveryCityRef: 'synthetic-city',
              label: 'Синтетичне місто',
              area: null,
              region: null,
            },
          ]
        : []
    const cached = this.cities.get(normalized)
    if (cached) return cached
    const result = await this.adapter().searchSettlements(query.trim())
    this.cities.set(normalized, result, 24 * 60 * 60 * 1000, result.length)
    return result
  }

  private async cityWarehouses(cityRef: string) {
    const cached = this.warehouses.get(cityRef)
    if (cached) return cached
    const result = await this.adapter().getWarehouses(cityRef)
    this.warehouses.set(cityRef, result, 60 * 60 * 1000, result.length)
    return result
  }

  async listWarehouses(cityRef: string, method: DeliveryInput['method'], query = '') {
    const normalized = query.trim().toLocaleLowerCase('uk-UA')
    if (this.fixtureMode()) {
      if (cityRef !== 'synthetic-city') return []
      const row = {
        ref: method === 'np_warehouse' ? 'synthetic-warehouse' : 'synthetic-postomat',
        cityRef,
        cityLabel: 'Синтетичне місто',
        label: method === 'np_warehouse' ? 'Синтетичне відділення' : 'Синтетичний поштомат',
        number: '1',
        shortAddress: null,
        categoryOfWarehouse: method === 'np_warehouse' ? 'Branch' : 'Postomat',
        typeOfWarehouseRef: null,
        kind: method,
        selectable: true,
      }
      return !normalized || row.label.toLocaleLowerCase('uk-UA').includes(normalized) ? [row] : []
    }
    return (await this.cityWarehouses(cityRef))
      .filter(
        (row) =>
          row.selectable &&
          row.kind === method &&
          (!normalized ||
            row.label.toLocaleLowerCase('uk-UA').includes(normalized) ||
            row.number.includes(normalized) ||
            row.shortAddress?.toLocaleLowerCase('uk-UA').includes(normalized)),
      )
      .slice(0, 50)
  }

  async validate(input: DeliveryInput) {
    if (this.fixtureMode()) {
      if (
        input.cityRef !== 'synthetic-city' ||
        input.warehouseRef !==
          (input.method === 'np_warehouse' ? 'synthetic-warehouse' : 'synthetic-postomat')
      )
        throw new DomainError(400, 'INVALID_DELIVERY_REF', 'Unknown test delivery reference')
      return {
        ...input,
        cityLabel: 'Synthetic city',
        warehouseLabel: 'Synthetic warehouse',
      }
    }
    const warehouse = (await this.cityWarehouses(input.cityRef)).find(
      (row) => row.ref === input.warehouseRef,
    )
    if (!warehouse || !warehouse.selectable || warehouse.kind !== input.method)
      throw new DomainError(400, 'INVALID_DELIVERY_REF', 'Delivery location is unavailable')
    return {
      ...input,
      cityLabel: warehouse.cityLabel,
      warehouseLabel: warehouse.label,
    }
  }
}

export const deliveryLookup = new DeliveryLookupService()
