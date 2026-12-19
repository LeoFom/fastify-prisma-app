import { z } from 'zod'

export const uuid = z.uuid()
export const currency = z.string().regex(/^[A-Z]{3}$/)
export const minor = z.number().int().safe().nonnegative()
export const isoDate = z.iso.datetime({ offset: true })
export const category = z.enum(['Coffee', 'Equipment', 'Merchandise'])

export const coffeeDetailsDTO = z.strictObject({
  coffeeType: z.enum(['Beans', 'Ground', 'Drip', 'Capsules']),
  roast: z.enum(['Light', 'Medium', 'Dark']).nullable(),
  originCountry: z.string().nullable(),
  region: z.string().nullable(),
  farm: z.string().nullable(),
  processingStation: z.string().nullable(),
  variety: z.string().nullable(),
  altitudeMin: z.number().int().nullable(),
  altitudeMax: z.number().int().nullable(),
  processingMethod: z.enum(['Washed', 'Natural', 'Honey', 'Anaerobic', 'SemiWashed']).nullable(),
  scaScore: z
    .string()
    .regex(/^(?:\d{1,2}\.\d{2}|100\.00)$/)
    .nullable(),
  arabicaPercent: z.number().int().nullable(),
  robustaPercent: z.number().int().nullable(),
  acidity: z.number().int().nullable(),
  sweetness: z.number().int().nullable(),
  bitterness: z.number().int().nullable(),
  body: z.number().int().nullable(),
  caffeineLevel: z.number().int().nullable(),
  weightGrams: z.number().int().nullable(),
  roastDate: isoDate.nullable(),
  flavorNotes: z.array(z.string()),
  brewingMethods: z.array(
    z.enum(['Espresso', 'Filter', 'V60', 'Aeropress', 'Chemex', 'Moka', 'Turkish', 'FrenchPress']),
  ),
})

export const productDTO = z.strictObject({
  id: uuid,
  slug: z.string(),
  sku: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
  category,
  priceMinor: minor,
  currency,
  memberDiscountPercent: z.string().regex(/^\d+\.\d{2}$/),
  stockQuantity: z.number().int().nonnegative(),
  isActive: z.boolean(),
  availableForPurchase: z.boolean(),
  revision: z.number().int().nonnegative(),
  coffeeDetails: coffeeDetailsDTO.nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
})

export const page = z.strictObject({
  number: z.number().int().positive(),
  size: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})
export const productsResponse = z.strictObject({ data: z.array(productDTO), page })
export const productResponse = z.strictObject({ data: productDTO })
export const profileDTO = z.strictObject({
  userId: uuid,
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  phone: z.string().nullable(),
  photoUrl: z.string().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
})
export const profileResponse = z.strictObject({ data: profileDTO.nullable() })
export const profilePatch = z
  .strictObject({
    firstName: z.string().min(2).max(100).nullable().optional(),
    lastName: z.string().min(2).max(100).nullable().optional(),
    phone: z.string().min(5).max(20).nullable().optional(),
    photoUrl: z.url().nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required')

// Cart and quote shapes are shared by Fastify and the Next BFF.
export const cartItemDTO = z.strictObject({
  id: uuid,
  productId: uuid,
  quantity: z.number().int().positive(),
  unitPriceMinor: minor,
  currency,
  product: productDTO.nullable(),
})
export const cartDTO = z.strictObject({
  id: uuid,
  revision: z.number().int().nonnegative(),
  currency,
  items: z.array(cartItemDTO),
  subtotalMinor: minor,
})
export const quoteLineDTO = z.strictObject({
  productId: uuid,
  productName: z.string().min(1),
  productSlug: z.string().min(1),
  sku: z.string().nullable(),
  quantity: z.number().int().min(1).max(99),
  unitPriceMinor: minor,
  lineTotalMinor: minor,
  currency: z.literal('UAH'),
})
export const quoteDeliveryDTO = z.strictObject({
  method: z.enum(['np_warehouse', 'np_postomat']),
  cityRef: z.string().min(1),
  warehouseRef: z.string().min(1),
  cityLabel: z.string().min(1),
  warehouseLabel: z.string().min(1),
})
export const deliveryCitiesResponse = z.strictObject({
  data: z.array(
    z.strictObject({
      settlementRef: z.string(),
      deliveryCityRef: z.string().nullable(),
      label: z.string(),
      area: z.string().nullable(),
      region: z.string().nullable(),
    }),
  ),
})
export const deliveryWarehousesResponse = z.strictObject({
  data: z.array(
    z.strictObject({
      ref: z.string(),
      cityRef: z.string(),
      cityLabel: z.string(),
      label: z.string(),
      number: z.string(),
      shortAddress: z.string().nullable(),
      kind: z.enum(['np_warehouse', 'np_postomat']),
    }),
  ),
})
export const quoteRequest = z.strictObject({
  cartRevision: z.number().int().nonnegative(),
  delivery: z.strictObject({
    method: z.enum(['np_warehouse', 'np_postomat']),
    cityRef: z.string().trim().min(1).max(100),
    warehouseRef: z.string().trim().min(1).max(100),
  }),
})
export const quoteDTO = z.strictObject({
  id: uuid,
  cartId: uuid,
  cartRevision: z.number().int().nonnegative(),
  currency: z.literal('UAH'),
  items: z.array(quoteLineDTO).min(1).max(50),
  delivery: quoteDeliveryDTO,
  subtotalMinor: minor,
  discountMinor: minor,
  shippingMinor: minor,
  totalMinor: minor,
  deliveryChargeMode: z.literal('recipient_pays_carrier'),
  carrierEstimateMinor: z.null(),
  expiresAt: isoDate,
})
export const orderItemDTO = z.strictObject({
  id: uuid,
  productId: uuid.nullable(),
  productName: z.string(),
  productSlug: z.string(),
  quantity: z.number().int().positive(),
  unitPriceMinor: minor,
  currency,
})
export const orderDTO = z.strictObject({
  id: uuid,
  orderNumber: z.string(),
  status: z.enum([
    'Pending',
    'Paid',
    'Processing',
    'Shipped',
    'Delivered',
    'Cancelled',
    'Refunded',
  ]),
  currency,
  subtotalMinor: minor,
  discountMinor: minor,
  shippingMinor: minor,
  totalMinor: minor,
  items: z.array(orderItemDTO),
  placedAt: isoDate,
})
export const orderStatus = orderDTO.shape.status
export const paymentStatus = z.enum(['Pending', 'Paid', 'Failed', 'Refunded'])
export const orderListQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
})
export const adminOrderListQuery = orderListQuery
  .extend({
    number: z.string().trim().min(1).max(100).optional(),
    status: orderStatus.optional(),
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
  })
  .refine((query) => !query.dateFrom || !query.dateTo || query.dateFrom <= query.dateTo, {
    message: 'dateFrom must be before dateTo',
    path: ['dateTo'],
  })
export const orderIdParam = z.strictObject({ id: uuid })
export const orderSummaryDTO = z.strictObject({
  id: uuid,
  orderNumber: z.string(),
  status: orderStatus,
  revision: z.number().int().nonnegative(),
  currency,
  totalMinor: minor,
  itemCount: z.number().int().nonnegative(),
  paymentStatus: paymentStatus.nullable(),
  placedAt: isoDate,
})
export const orderListResponse = z.strictObject({ data: z.array(orderSummaryDTO), page })
export const orderDetailDTO = orderSummaryDTO.extend({
  subtotalMinor: minor,
  shippingMinor: minor,
  discountMinor: minor,
  items: z.array(
    z.strictObject({
      id: uuid,
      productName: z.string(),
      productSlug: z.string(),
      sku: z.string().nullable(),
      weightGrams: z.number().int().nullable(),
      quantity: z.number().int().positive(),
      unitPriceMinor: minor,
      discountPercent: z.string().regex(/^\d{1,3}\.\d{2}$/),
      currency,
    }),
  ),
  contact: z.strictObject({ email: z.string(), phone: z.string().nullable() }),
  delivery: z
    .strictObject({
      firstName: z.string(),
      lastName: z.string(),
      phone: z.string().nullable(),
      country: z.string(),
      city: z.string(),
      postalCode: z.string().nullable(),
      addressLine1: z.string(),
      addressLine2: z.string().nullable(),
      method: z.string().nullable(),
      trackingNumber: z.string().nullable(),
    })
    .nullable(),
  payment: z
    .strictObject({
      method: z.string(),
      status: paymentStatus,
      amountMinor: minor,
      paidAt: isoDate.nullable(),
    })
    .nullable(),
  events: z.array(
    z.strictObject({
      action: z.string(),
      fromStatus: orderStatus.nullable(),
      toStatus: orderStatus,
      createdAt: isoDate,
    }),
  ),
})
export const orderDetailResponse = z.strictObject({ data: orderDetailDTO })
export const orderTransitionInput = z
  .strictObject({
    action: z.enum(['accept', 'cancel', 'ship', 'deliver', 'confirmCodPayment']),
    operationId: uuid,
    expectedRevision: z.number().int().nonnegative(),
    amountMinor: minor.positive().optional(),
    reason: z.string().trim().min(3).max(500).optional(),
    trackingNumber: z
      .string()
      .regex(/^\d{14}$/)
      .optional(),
  })
  .superRefine((input, context) => {
    if (input.action === 'cancel' && !input.reason)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Cancellation reason required',
      })
    if (input.action === 'ship' && !input.trackingNumber)
      context.addIssue({
        code: 'custom',
        path: ['trackingNumber'],
        message: 'Tracking number required',
      })
    if (input.action !== 'ship' && input.trackingNumber)
      context.addIssue({
        code: 'custom',
        path: ['trackingNumber'],
        message: 'Unexpected tracking number',
      })
    if (input.action === 'confirmCodPayment' && input.amountMinor === undefined)
      context.addIssue({
        code: 'custom',
        path: ['amountMinor'],
        message: 'Confirmed amount required',
      })
    if (input.action !== 'confirmCodPayment' && input.amountMinor !== undefined)
      context.addIssue({
        code: 'custom',
        path: ['amountMinor'],
        message: 'Unexpected confirmed amount',
      })
    if (input.action === 'confirmCodPayment' && input.reason)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Unexpected reason',
      })
  })
export const orderTransitionResponse = z.strictObject({
  data: z.strictObject({
    orderId: uuid,
    eventId: uuid,
    status: orderStatus,
    revision: z.number().int().nonnegative(),
    inventoryState: z.enum(['LegacyUntracked', 'Reserved', 'Committed', 'Released']),
    trackingNumber: z.string().nullable(),
  }),
  replayed: z.boolean(),
})
export const codReceiptsSummaryResponse = z.strictObject({
  data: z.strictObject({
    currency: z.literal('UAH'),
    count: z.number().int().nonnegative(),
    totalMinor: z.string().regex(/^\d+$/),
  }),
})
export const checkoutReceiptDTO = z.strictObject({
  orderId: uuid,
  orderNumber: z.string().min(1),
  currency: z.literal('UAH'),
  subtotalMinor: minor,
  discountMinor: minor,
  shippingMinor: minor,
  totalMinor: minor,
  items: z.array(quoteLineDTO).min(1).max(50),
  delivery: quoteDeliveryDTO,
  deliveryChargeMode: z.literal('recipient_pays_carrier'),
  carrierEstimateMinor: z.null(),
  paymentMethod: z.literal('cash_on_delivery'),
  placedAt: isoDate,
})

export const apiError = z.strictObject({
  error: z.strictObject({
    code: z.string(),
    message: z.string(),
    fieldErrors: z.record(z.string(), z.array(z.string())),
    requestId: z.string(),
  }),
})
export const productQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  category: category.optional(),
  roast: z.enum(['Light', 'Medium', 'Dark']).optional(),
  sort: z.enum(['newest', 'oldest', 'name', 'price_asc', 'price_desc']).default('newest'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
})
export const adminProductQuery = productQuery.extend({
  status: z.enum(['all', 'active', 'inactive']).default('all'),
})
export const productIdParam = z.strictObject({ id: uuid })
export const productSlugParam = z.strictObject({ slug: z.string().min(1).max(200) })

const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable().optional()
const percent = z.number().int().min(0).max(100).nullable().optional()
const altitude = z.number().int().min(0).max(10000).nullable().optional()
const flavorNotes = z
  .array(z.string().trim().min(1).max(60))
  .max(20)
  .refine(
    (notes) => new Set(notes.map((note) => note.toLocaleLowerCase('uk-UA'))).size === notes.length,
  )
  .optional()
const brewingMethods = z
  .array(
    z.enum(['Espresso', 'Filter', 'V60', 'Aeropress', 'Chemex', 'Moka', 'Turkish', 'FrenchPress']),
  )
  .max(8)
  .refine((methods) => new Set(methods).size === methods.length)
  .optional()
const scaScore = z
  .string()
  .regex(/^(?:\d{1,2}(?:\.\d{1,2})?|100(?:\.0{1,2})?)$/)
  .nullable()
  .optional()
const coffeeWriteFields = {
  roast: z.enum(['Light', 'Medium', 'Dark']).nullable().optional(),
  originCountry: optionalText(100),
  region: optionalText(120),
  farm: optionalText(120),
  processingStation: optionalText(120),
  variety: optionalText(120),
  altitudeMin: altitude,
  altitudeMax: altitude,
  processingMethod: z
    .enum(['Washed', 'Natural', 'Honey', 'Anaerobic', 'SemiWashed'])
    .nullable()
    .optional(),
  scaScore,
  arabicaPercent: percent,
  robustaPercent: percent,
  weightGrams: z.number().int().min(1).max(100000).nullable().optional(),
  roastDate: isoDate.nullable().optional(),
  flavorNotes,
  brewingMethods,
}
export const coffeeDetailsCreateInput = z.strictObject({
  coffeeType: z.enum(['Beans', 'Ground', 'Drip', 'Capsules']),
  ...coffeeWriteFields,
})
export const coffeeDetailsPatchInput = z
  .strictObject({
    coffeeType: z.enum(['Beans', 'Ground', 'Drip', 'Capsules']).optional(),
    ...coffeeWriteFields,
  })
  .refine((value) => Object.keys(value).length > 0, 'At least one coffee field is required')

const imageUrlWrite = z
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  }, 'An HTTPS image URL is required')
  .nullable()
  .optional()
const productWriteFields = {
  name: z.string().trim().min(2).max(160),
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .min(1)
    .max(64)
    .regex(/^[A-Z0-9][A-Z0-9._-]*$/)
    .nullable()
    .optional(),
  description: z.string().max(10000).nullable().optional(),
  imageUrl: imageUrlWrite,
  category,
  priceMinor: minor.max(9_999_999_999),
  currency: z.literal('UAH'),
  isActive: z.boolean(),
}
export const productCreateInput = z
  .strictObject({
    ...productWriteFields,
    initialStockQuantity: z.number().int().min(0).max(1_000_000).default(0),
    coffeeDetails: coffeeDetailsCreateInput.nullable().optional(),
  })
  .superRefine((value, context) => {
    if (value.category === 'Coffee' && !value.coffeeDetails)
      context.addIssue({
        code: 'custom',
        path: ['coffeeDetails'],
        message: 'Coffee details are required',
      })
    if (value.category !== 'Coffee' && value.coffeeDetails)
      context.addIssue({
        code: 'custom',
        path: ['coffeeDetails'],
        message: 'Only coffee may have coffee details',
      })
  })

export const productPatchInput = z
  .strictObject({
    expectedRevision: z.number().int().nonnegative(),
    name: productWriteFields.name.optional(),
    sku: productWriteFields.sku,
    description: productWriteFields.description,
    imageUrl: imageUrlWrite,
    category: category.optional(),
    priceMinor: productWriteFields.priceMinor.optional(),
    currency: z.literal('UAH').optional(),
    isActive: z.boolean().optional(),
    coffeeDetails: coffeeDetailsPatchInput.nullable().optional(),
  })
  .refine(
    (value) => Object.keys(value).some((key) => key !== 'expectedRevision'),
    'A change is required',
  )
export const stockAdjustmentInput = z.strictObject({
  delta: z
    .number()
    .int()
    .min(-1_000_000)
    .max(1_000_000)
    .refine((value) => value !== 0),
  reason: z.string().trim().min(3).max(500),
  operationId: uuid,
})
export const stockAdjustmentResponse = z.strictObject({
  data: z.strictObject({
    id: uuid,
    productId: uuid,
    delta: z.number().int(),
    balanceAfter: z.number().int().nonnegative(),
    reason: z.string(),
    operationId: uuid,
    createdAt: isoDate,
  }),
})
export const reservedCartWrite = z.strictObject({
  productId: uuid,
  quantity: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative(),
})
export const cartPatchInput = z.strictObject({
  quantity: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative(),
})
export const checkoutCreateInput = z.strictObject({
  quoteId: uuid,
  contact: z.strictObject({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().regex(/^\+380\d{9}$/),
    email: z.email().optional(),
  }),
  delivery: z.strictObject({
    method: z.enum(['np_warehouse', 'np_postomat']),
    cityRef: z.string().trim().min(1).max(100),
    warehouseRef: z.string().trim().min(1).max(100),
  }),
  paymentMethod: z.literal('cash_on_delivery'),
  comment: z.string().trim().max(500).optional(),
})
export const reservedCheckoutWrite = checkoutCreateInput

export type ProductDTO = z.infer<typeof productDTO>
export type CoffeeDetailsDTO = z.infer<typeof coffeeDetailsDTO>
export type CartDTO = z.infer<typeof cartDTO>
export type QuoteDTO = z.infer<typeof quoteDTO>
export type QuoteRequest = z.infer<typeof quoteRequest>
export type CheckoutCreateInput = z.infer<typeof checkoutCreateInput>
export type CheckoutReceiptDTO = z.infer<typeof checkoutReceiptDTO>
export type OrderDTO = z.infer<typeof orderDTO>
export type ProfileDTO = z.infer<typeof profileDTO>
export type ApiError = z.infer<typeof apiError>
export type ProductCreateInput = z.infer<typeof productCreateInput>
export type ProductPatchInput = z.infer<typeof productPatchInput>
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentInput>
export type CoffeeDetailsCreateInput = z.infer<typeof coffeeDetailsCreateInput>
export type CoffeeDetailsPatchInput = z.infer<typeof coffeeDetailsPatchInput>
