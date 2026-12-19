import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import prettier from 'prettier'
import * as contract from '../src/contracts/v1/schema.ts'

const schemas = {
  ApiError: contract.apiError,
  CartDTO: contract.cartDTO,
  CartItemDTO: contract.cartItemDTO,
  CoffeeDetailsDTO: contract.coffeeDetailsDTO,
  OrderDTO: contract.orderDTO,
  OrderItemDTO: contract.orderItemDTO,
  OrderSummaryDTO: contract.orderSummaryDTO,
  OrderDetailDTO: contract.orderDetailDTO,
  OrderListResponse: contract.orderListResponse,
  OrderDetailResponse: contract.orderDetailResponse,
  OrderTransitionInput: contract.orderTransitionInput,
  OrderTransitionResponse: contract.orderTransitionResponse,
  CodReceiptsSummaryResponse: contract.codReceiptsSummaryResponse,
  OrderListQuery: contract.orderListQuery,
  AdminOrderListQuery: contract.adminOrderListQuery,
  Pagination: contract.page,
  ProductDTO: contract.productDTO,
  ProductCreateInput: contract.productCreateInput,
  ProductPatchInput: contract.productPatchInput,
  StockAdjustmentInput: contract.stockAdjustmentInput,
  StockAdjustmentResponse: contract.stockAdjustmentResponse,
  CoffeeDetailsCreateInput: contract.coffeeDetailsCreateInput,
  CoffeeDetailsPatchInput: contract.coffeeDetailsPatchInput,
  ProductResponse: contract.productResponse,
  ProductsResponse: contract.productsResponse,
  ProfileDTO: contract.profileDTO,
  ProfileResponse: contract.profileResponse,
  ProfilePatch: contract.profilePatch,
  QuoteDTO: contract.quoteDTO,
  QuoteRequest: contract.quoteRequest,
  QuoteLineDTO: contract.quoteLineDTO,
  QuoteDeliveryDTO: contract.quoteDeliveryDTO,
  DeliveryCitiesResponse: contract.deliveryCitiesResponse,
  DeliveryWarehousesResponse: contract.deliveryWarehousesResponse,
  CheckoutCreateInput: contract.checkoutCreateInput,
  CheckoutReceiptDTO: contract.checkoutReceiptDTO,
  ProductQuery: contract.productQuery,
  AdminProductQuery: contract.adminProductQuery,
  ReservedCartWrite: contract.reservedCartWrite,
  CartPatchInput: contract.cartPatchInput,
  ReservedCheckoutWrite: contract.reservedCheckoutWrite,
}
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const errorResponse = {
  description: 'Structured error',
  content: { 'application/json': { schema: ref('ApiError') } },
}
const response = (name: string, description: string) => ({
  description,
  content: { 'application/json': { schema: ref(name) } },
})

const source = readFileSync(resolve('src/contracts/v1/schema.ts'))
const sha256 = createHash('sha256').update(source).digest('hex')
const document = {
  openapi: '3.1.0',
  info: {
    title: 'Coffeo API contract',
    version: '1.0.0',
    description:
      'Versioned catalog, cart and test-only checkout contract. Live delivery validation is pending.',
  },
  servers: [{ url: '/v1' }],
  'x-contract-source-sha256': sha256,
  components: {
    securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'accessToken' } },
    schemas: Object.fromEntries(
      Object.entries(schemas).map(([name, schema]) => [
        name,
        z.toJSONSchema(schema, { target: 'draft-2020-12' }),
      ]),
    ),
  },
  paths: {
    '/delivery/cities': {
      get: {
        operationId: 'searchDeliveryCities',
        description:
          'Search Nova Poshta settlements; DeliveryCity is the warehouse city reference.',
        parameters: [{ name: 'query', in: 'query', required: true, schema: { type: 'string' } }],
        responses: {
          '200': response('DeliveryCitiesResponse', 'Normalized settlements'),
          '400': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/delivery/warehouses': {
      get: {
        operationId: 'searchDeliveryWarehouses',
        description: 'Selectable branches or postomats in one DeliveryCity, at most 50 results.',
        parameters: [
          { name: 'cityRef', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'method', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'query', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          '200': response('DeliveryWarehousesResponse', 'Normalized delivery locations'),
          '400': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/products': {
      get: {
        operationId: 'listProducts',
        description: 'Active catalog; stable pagination.',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'category', in: 'query', schema: { type: 'string' } },
          { name: 'roast', in: 'query', schema: { type: 'string' } },
          { name: 'sort', in: 'query', schema: { type: 'string' } },
          { name: 'page', in: 'query', schema: { type: 'integer' } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer' } },
        ],
        responses: {
          '200': response('ProductsResponse', 'Products'),
          '400': errorResponse,
          '500': errorResponse,
        },
      },
    },
    '/products/{id}': {
      get: {
        operationId: 'getProduct',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': response('ProductResponse', 'Product'),
          '400': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/products/slug/{slug}': {
      get: {
        operationId: 'getProductBySlug',
        parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': response('ProductResponse', 'Product'), '404': errorResponse },
      },
    },
    '/profile/me': {
      get: {
        operationId: 'getProfile',
        security: [{ sessionCookie: [] }],
        responses: { '200': response('ProfileResponse', 'Profile or null'), '401': errorResponse },
      },
      patch: {
        operationId: 'patchProfile',
        security: [{ sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('ProfilePatch') } },
        },
        responses: {
          '200': response('ProfileResponse', 'Updated profile'),
          '400': errorResponse,
          '401': errorResponse,
        },
      },
    },
    '/cart': {
      get: {
        operationId: 'getCart',
        security: [{ sessionCookie: [] }],
        responses: { '200': response('CartDTO', 'Revisioned cart'), '401': errorResponse },
      },
    },
    '/cart/items': {
      post: {
        operationId: 'addCartItem',
        description: 'Add a server-priced UAH item if expectedRevision matches.',
        security: [{ sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('ReservedCartWrite') } },
        },
        responses: {
          '201': response('CartDTO', 'Updated cart'),
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/cart/items/{id}': {
      patch: {
        operationId: 'setCartItemQuantity',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('CartPatchInput') } },
        },
        responses: { '200': response('CartDTO', 'Updated cart'), '409': errorResponse },
      },
      delete: {
        operationId: 'removeCartItem',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          {
            name: 'expectedRevision',
            in: 'query',
            required: true,
            schema: { type: 'integer', minimum: 0 },
          },
        ],
        responses: { '200': response('CartDTO', 'Updated cart'), '409': errorResponse },
      },
    },
    '/checkout/quotes': {
      post: {
        operationId: 'createCheckoutQuote',
        description: 'Server-priced quote after live delivery location validation.',
        security: [{ sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('QuoteRequest') } },
        },
        responses: {
          '201': response('QuoteDTO', 'Server-priced, non-reserving quote'),
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
          '422': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/orders': {
      get: {
        operationId: 'listMyOrders',
        description: 'Owner-scoped, newest-first order summaries with stable pagination.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50 } },
        ],
        responses: {
          '200': response('OrderListResponse', 'Own order summaries'),
          '400': errorResponse,
          '401': errorResponse,
          '503': errorResponse,
        },
      },
      post: {
        operationId: 'createOrder',
        description:
          'Atomic COD checkout after fresh delivery validation outside the stock transaction.',
        security: [{ sessionCookie: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('CheckoutCreateInput') } },
        },
        responses: {
          '200': response('CheckoutReceiptDTO', 'Replayed checkout receipt'),
          '201': response('CheckoutReceiptDTO', 'Created order receipt'),
          '400': errorResponse,
          '401': errorResponse,
          '409': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/orders/{id}': {
      get: {
        operationId: 'getMyOrder',
        description: 'Own order detail; foreign and missing IDs both return 404.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': response('OrderDetailResponse', 'Own order detail'),
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/admin/orders': {
      get: {
        operationId: 'listAdminOrders',
        description: 'Admin-only order queue; filters and stable pagination.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'number', in: 'query', schema: { type: 'string', maxLength: 100 } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'dateFrom', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'dateTo', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50 } },
        ],
        responses: {
          '200': response('OrderListResponse', 'Admin order summaries'),
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/admin/orders/{id}': {
      get: {
        operationId: 'getAdminOrder',
        description: 'Admin-only order detail without internal payment or session secrets.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': response('OrderDetailResponse', 'Admin order detail'),
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/admin/cod-receipts/summary': {
      get: {
        operationId: 'getAdminCodReceiptsSummary',
        description:
          'Total confirmed COD receipts in UAH; pending and cancelled orders are excluded.',
        security: [{ sessionCookie: [] }],
        responses: {
          '200': response('CodReceiptsSummaryResponse', 'Confirmed COD receipts summary'),
          '401': errorResponse,
          '403': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/admin/orders/{id}/actions': {
      post: {
        operationId: 'transitionAdminOrder',
        description:
          'Idempotent admin action with expected revision; cancellation releases stock once, COD confirmation records full received amount.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('OrderTransitionInput') } },
        },
        responses: {
          '200': response('OrderTransitionResponse', 'Transition or idempotent replay'),
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/checkout/requests/{key}': {
      get: {
        operationId: 'getCheckoutRequest',
        description: 'Recover the receipt for an owner-scoped idempotency key.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'key', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': response('CheckoutReceiptDTO', 'Completed checkout receipt'),
          '400': errorResponse,
          '401': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/admin/products': {
      get: {
        operationId: 'listAdminProducts',
        description: 'Admin catalog including inactive products; filtered and paginated.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'category', in: 'query', schema: { type: 'string' } },
          { name: 'roast', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'sort', in: 'query', schema: { type: 'string' } },
          { name: 'page', in: 'query', schema: { type: 'integer' } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer' } },
        ],
        responses: {
          '200': response('ProductsResponse', 'Admin products'),
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
        },
      },
      post: {
        operationId: 'createProduct',
        description: 'Create one sellable SKU and optional coffee details atomically.',
        security: [{ sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('ProductCreateInput') } },
        },
        responses: {
          '201': response('ProductResponse', 'Created product'),
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/admin/products/{id}': {
      patch: {
        operationId: 'patchProduct',
        description: 'Patch product and coffee details if expectedRevision matches.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('ProductPatchInput') } },
        },
        responses: {
          '200': response('ProductResponse', 'Updated product'),
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/admin/products/{id}/stock-adjustments': {
      post: {
        operationId: 'adjustProductStock',
        description: 'Idempotent, atomic manual stock adjustment by a current Admin.',
        security: [{ sessionCookie: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('StockAdjustmentInput') } },
        },
        responses: {
          '200': response('StockAdjustmentResponse', 'Applied or replayed movement'),
          '400': errorResponse,
          '401': errorResponse,
          '403': errorResponse,
          '404': errorResponse,
          '409': errorResponse,
        },
      },
    },
  },
}

const target = resolve('openapi/coffeo.v1.json')
async function main() {
  const options = (await prettier.resolveConfig(target)) ?? {}
  const output = await prettier.format(JSON.stringify(document), { ...options, filepath: target })
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== output) throw new Error('OpenAPI artifact is stale')
  } else {
    mkdirSync(resolve('openapi'), { recursive: true })
    writeFileSync(target, output)
  }
  process.stdout.write(`Coffeo v1 source SHA-256: ${sha256}\n`)
}
void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
