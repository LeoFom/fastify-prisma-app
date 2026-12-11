export function decimalToNumber(value: unknown): number {
  if (typeof value === 'number') {
    return value
  }

  if (typeof value === 'string') {
    return Number(value)
  }

  if (
    value != null &&
    typeof value === 'object' &&
    'toNumber' in value &&
    typeof (value as { toNumber: () => number }).toNumber === 'function'
  ) {
    return (value as { toNumber: () => number }).toNumber()
  }

  return Number(value)
}

type DecimalLike = { toNumber?: () => number } | number | string | null

type OrderRecord = {
  id: string
  userId: string
  orderNumber: string
  status: string
  email: string
  phone: string | null
  subtotalAmount: DecimalLike
  shippingAmount: DecimalLike
  discountAmount: DecimalLike
  totalAmount: DecimalLike
  notes: string | null
  currency: string
  placedAt: Date
  createdAt: Date
  updatedAt: Date
  items: Array<{
    id: string
    productId: string | null
    productName: string
    productSlug: string
    imageUrl: string | null
    category: string
    unitPrice: DecimalLike
    discountPercent: DecimalLike
    quantity: number
  }>
  shippingAddress: {
    firstName: string
    lastName: string
    phone: string | null
    country: string
    city: string
    postalCode: string | null
    addressLine1: string
    addressLine2: string | null
  } | null
  payment: {
    amount: DecimalLike
    method: string
    status: string
    transactionId: string | null
    provider: string | null
    paidAt: Date | null
  } | null
}

export function serializeOrder(order: OrderRecord) {
  return {
    id: order.id,
    userId: order.userId,
    orderNumber: order.orderNumber,
    status: order.status,
    email: order.email,
    phone: order.phone,
    subtotalAmount: decimalToNumber(order.subtotalAmount),
    shippingAmount: decimalToNumber(order.shippingAmount),
    discountAmount: decimalToNumber(order.discountAmount),
    totalAmount: decimalToNumber(order.totalAmount),
    notes: order.notes,
    currency: order.currency,
    placedAt: order.placedAt,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    items: order.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      productSlug: item.productSlug,
      imageUrl: item.imageUrl,
      category: item.category,
      unitPrice: decimalToNumber(item.unitPrice),
      discountPercent: decimalToNumber(item.discountPercent),
      quantity: item.quantity,
    })),
    shippingAddress: order.shippingAddress,
    payment: order.payment
      ? {
          amount: decimalToNumber(order.payment.amount),
          method: order.payment.method,
          status: order.payment.status,
          transactionId: order.payment.transactionId,
          provider: order.payment.provider,
          paidAt: order.payment.paidAt,
        }
      : null,
  }
}
