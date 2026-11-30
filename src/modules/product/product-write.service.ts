import type { Prisma } from '@prisma/client'
import slugify from 'slugify'
import { transliterate } from 'transliteration'
import type { ProductRecord } from '../../contracts/v1/mappers'
import {
  coffeeDetailsCreateInput,
  type CoffeeDetailsCreateInput,
  type CoffeeDetailsPatchInput,
  type ProductCreateInput,
  type ProductPatchInput,
} from '../../contracts/v1/schema'
import { DomainError } from '../../shared/http/errors'
import {
  ProductWriteRepository,
  type CoffeeWrite,
  type ProductWritePlan,
} from './product-write.repository'

function invalid(field: string, message: string): never {
  throw new DomainError(400, 'VALIDATION_FAILED', 'Validation failed', { [field]: [message] })
}

function priceDecimal(minor: number): string {
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`
}

function validateImageUrl(value: string | null | undefined): void {
  if (!value) return
  const url = new URL(value)
  const hosts = (process.env.PRODUCT_IMAGE_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)
  if (url.port || !hosts.includes(url.hostname.toLowerCase()))
    invalid('imageUrl', 'Image host is not approved')
}

function validateCoffeeRanges(details: {
  altitudeMin?: number | null
  altitudeMax?: number | null
  arabicaPercent?: number | null
  robustaPercent?: number | null
}): void {
  if (
    details.altitudeMin != null &&
    details.altitudeMax != null &&
    details.altitudeMin > details.altitudeMax
  )
    invalid('coffeeDetails.altitudeMax', 'Maximum altitude must be at least minimum altitude')
  if (
    details.arabicaPercent != null &&
    details.robustaPercent != null &&
    details.arabicaPercent + details.robustaPercent !== 100
  )
    invalid('coffeeDetails.robustaPercent', 'Coffee percentages must total 100')
}

function noteConnections(notes: string[]) {
  return notes.map((name) => ({ where: { name }, create: { name } }))
}

function coffeeCreateData(
  details: CoffeeDetailsCreateInput,
): Prisma.CoffeeDetailsCreateWithoutProductInput {
  const { flavorNotes, roastDate, ...fields } = details
  return {
    ...fields,
    roastDate: roastDate ? new Date(roastDate) : roastDate,
    brewingMethods: details.brewingMethods ?? [],
    ...(flavorNotes ? { flavorNotes: { connectOrCreate: noteConnections(flavorNotes) } } : {}),
  }
}

function coffeePatchData(details: CoffeeDetailsPatchInput): Prisma.CoffeeDetailsUpdateInput {
  const { flavorNotes, roastDate, ...fields } = details
  return {
    ...fields,
    ...('roastDate' in details ? { roastDate: roastDate ? new Date(roastDate) : roastDate } : {}),
    ...(flavorNotes
      ? { flavorNotes: { set: [], connectOrCreate: noteConnections(flavorNotes) } }
      : {}),
  }
}

function isUniqueError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002')
}

function baseSlug(name: string): string {
  return (
    slugify(transliterate(name), { lower: true, strict: true, trim: true }).slice(0, 180) ||
    'product'
  )
}

export class ProductWriteService {
  constructor(private readonly repository = new ProductWriteRepository()) {}

  async create(input: ProductCreateInput): Promise<ProductRecord> {
    validateImageUrl(input.imageUrl)
    if (input.category === 'Coffee') {
      if (!input.coffeeDetails) invalid('coffeeDetails', 'Coffee details are required')
      validateCoffeeRanges(input.coffeeDetails)
    }
    const base = baseSlug(input.name)
    for (let attempt = 0; attempt < 5; attempt++) {
      const slug = attempt === 0 ? base : `${base}-${attempt}`
      const data: Prisma.ProductCreateInput = {
        slug,
        name: input.name,
        sku: input.sku ?? null,
        description: input.description ?? null,
        imageUrl: input.imageUrl ?? null,
        category: input.category,
        price: priceDecimal(input.priceMinor),
        currency: input.currency,
        isActive: input.isActive,
        stockQuantity: input.initialStockQuantity,
        ...(input.coffeeDetails
          ? { coffeeDetails: { create: coffeeCreateData(input.coffeeDetails) } }
          : {}),
      }
      try {
        return await this.repository.create(data)
      } catch (error) {
        if (isUniqueError(error)) {
          if (input.sku && (await this.repository.skuExists(input.sku)))
            throw new DomainError(409, 'SKU_CONFLICT', 'SKU already exists')
          if (await this.repository.slugExists(slug)) continue
        }
        throw error
      }
    }
    throw new DomainError(409, 'SLUG_CONFLICT', 'Could not allocate a unique slug')
  }

  async patch(id: string, input: ProductPatchInput): Promise<ProductRecord> {
    validateImageUrl(input.imageUrl)
    let result
    try {
      result = await this.repository.patch(id, input.expectedRevision, (current) =>
        this.preparePatch(current, input),
      )
    } catch (error) {
      if (isUniqueError(error) && input.sku && (await this.repository.skuExists(input.sku, id)))
        throw new DomainError(409, 'SKU_CONFLICT', 'SKU already exists')
      throw error
    }
    if (result.kind === 'missing') throw new DomainError(404, 'NOT_FOUND', 'Product not found')
    if (result.kind === 'conflict')
      throw new DomainError(409, 'REVISION_CONFLICT', 'Product changed; reload before editing')
    return result.product
  }

  private preparePatch(current: ProductRecord, input: ProductPatchInput): ProductWritePlan {
    const nextCategory = input.category ?? current.category
    if (input.currency === 'UAH' && current.currency !== 'UAH' && input.priceMinor === undefined)
      invalid('priceMinor', 'Set a new UAH price when changing currency')
    if (input.priceMinor !== undefined && current.currency !== 'UAH' && input.currency !== 'UAH')
      invalid('currency', 'Set UAH currency explicitly with a new price')

    let coffee: CoffeeWrite = { action: 'none' }
    if (nextCategory === 'Coffee') {
      if (input.coffeeDetails === null)
        invalid('coffeeDetails', 'Coffee details cannot be removed from coffee')
      if (current.coffeeDetails) {
        if (input.coffeeDetails) {
          validateCoffeeRanges({ ...current.coffeeDetails, ...input.coffeeDetails })
          coffee = { action: 'update', data: coffeePatchData(input.coffeeDetails) }
        }
      } else {
        if (!input.coffeeDetails || !input.coffeeDetails.coffeeType)
          invalid('coffeeDetails.coffeeType', 'Coffee type is required')
        const details = coffeeDetailsCreateInput.parse(input.coffeeDetails)
        validateCoffeeRanges(details)
        coffee = { action: 'create', data: coffeeCreateData(details) }
      }
    } else {
      if (input.coffeeDetails && typeof input.coffeeDetails === 'object')
        invalid('coffeeDetails', 'Only coffee may have coffee details')
      if (current.coffeeDetails) {
        if (input.coffeeDetails !== null)
          invalid('coffeeDetails', 'Explicit null is required to remove coffee details')
        coffee = { action: 'delete' }
      }
    }

    const product: Prisma.ProductUpdateManyMutationInput = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.sku !== undefined ? { sku: input.sku } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.priceMinor !== undefined ? { price: priceDecimal(input.priceMinor) } : {}),
      ...(input.currency !== undefined ? { currency: input.currency } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    }
    return { product, coffee }
  }
}
