import type { Prisma } from '@prisma/client'
import type { ProductDTO, ProfileDTO } from './schema'
import { decimalToMinor } from '../../shared/money/money'
export { decimalToMinor } from '../../shared/money/money'

const productInclude = { coffeeDetails: { include: { flavorNotes: true } } } as const
export type ProductRecord = Prisma.ProductGetPayload<{ include: typeof productInclude }>
export { productInclude }

export function toProductDTO(product: ProductRecord): ProductDTO {
  const details = product.coffeeDetails
  return {
    id: product.id,
    slug: product.slug,
    sku: product.sku,
    name: product.name,
    description: product.description,
    imageUrl: product.imageUrl,
    category: product.category,
    priceMinor: decimalToMinor(product.price),
    currency: product.currency,
    memberDiscountPercent: product.memberDiscountPercent.toFixed(2),
    stockQuantity: product.stockQuantity,
    isActive: product.isActive,
    availableForPurchase: product.isActive && product.stockQuantity > 0,
    revision: product.revision,
    coffeeDetails: details
      ? {
          coffeeType: details.coffeeType,
          roast: details.roast,
          originCountry: details.originCountry,
          region: details.region,
          farm: details.farm,
          processingStation: details.processingStation,
          variety: details.variety,
          altitudeMin: details.altitudeMin,
          altitudeMax: details.altitudeMax,
          processingMethod: details.processingMethod,
          scaScore: details.scaScore?.toFixed(2) ?? null,
          arabicaPercent: details.arabicaPercent,
          robustaPercent: details.robustaPercent,
          acidity: details.acidity,
          sweetness: details.sweetness,
          bitterness: details.bitterness,
          body: details.body,
          caffeineLevel: details.caffeineLevel,
          weightGrams: details.weightGrams,
          roastDate: details.roastDate?.toISOString() ?? null,
          flavorNotes: details.flavorNotes.map((note) => note.name),
          brewingMethods: details.brewingMethods,
        }
      : null,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  }
}

type ProfileRecord = Prisma.ProfileGetPayload<Record<string, never>>
export function toProfileDTO(profile: ProfileRecord): ProfileDTO {
  return {
    userId: profile.userId,
    firstName: profile.firstName,
    lastName: profile.lastName,
    phone: profile.phone,
    photoUrl: profile.photoUrl,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  }
}
