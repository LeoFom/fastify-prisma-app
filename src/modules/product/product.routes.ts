import { FastifyInstance } from 'fastify'
import { ProductRepository } from './product.repository'
import { ProductService } from './product.service'
import { ProductController } from './product.controller'
import { prisma } from '../../config/prisma'
import { authMiddleware } from '../../shared/plugins/auth'
import { adminMiddleware } from '../../shared/plugins/admin'
import { DomainError, sendMappedError } from '../../shared/http/errors'
import type { FastifyReply, FastifyRequest } from 'fastify'

const repository = new ProductRepository(prisma)
const service = new ProductService(repository)
const controller = new ProductController(service)

const requireAdmin = {
  preHandler: [authMiddleware, adminMiddleware],
}

const legacyWriteUnavailable = (request: FastifyRequest, reply: FastifyReply) =>
  sendMappedError(
    request,
    reply,
    new DomainError(501, 'FEATURE_NOT_AVAILABLE', 'Use the versioned product write API'),
  )

export async function productRoutes(fastify: FastifyInstance) {
  fastify.get('/', controller.getAll)
  fastify.get('/:id', controller.getById)
  fastify.get('/slug/:slug', controller.getBySlug)
  fastify.post('/', requireAdmin, legacyWriteUnavailable)
  fastify.patch<{ Params: { id: string } }>('/:id', requireAdmin, legacyWriteUnavailable)
  fastify.delete<{ Params: { id: string } }>('/:id', requireAdmin, legacyWriteUnavailable)
}
