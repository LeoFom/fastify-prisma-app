import { FastifyInstance } from 'fastify'
import { CartRepository } from './cart.repository'
import { CartService } from './cart.service'
import { CartController } from './cart.controller'
import { prisma } from '../../config/prisma'
import { authMiddleware } from '../../shared/plugins/auth'
import { DomainError, sendMappedError } from '../../shared/http/errors'

const repository = new CartRepository(prisma)
const service = new CartService(repository)
const controller = new CartController(service)

export async function cartRoutes(fastify: FastifyInstance) {
  fastify.addHook('preHandler', authMiddleware)

  fastify.get('/', controller.getAll)
  fastify.get('/:id', controller.getById)
  const legacyWrite = async (
    request: Parameters<typeof sendMappedError>[0],
    reply: Parameters<typeof sendMappedError>[1],
  ) =>
    sendMappedError(
      request,
      reply,
      new DomainError(410, 'LEGACY_CART_WRITE_DISABLED', 'Use revision-aware /v1/cart'),
    )
  fastify.post('/', legacyWrite)
  fastify.patch('/:id', legacyWrite)
  fastify.delete('/:id', legacyWrite)
}
