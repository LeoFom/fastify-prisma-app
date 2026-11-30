import type { FastifyReply, FastifyRequest } from 'fastify'
import { adminProductQuery, productQuery, productsResponse } from '../../contracts/v1/schema'
import { ProductListService } from './product-list.service'

export class ProductListController {
  constructor(private readonly service = new ProductListService()) {}

  publicList = async (request: FastifyRequest, reply: FastifyReply) => {
    const query = productQuery.parse(request.query)
    return reply.send(productsResponse.parse(await this.service.list(query)))
  }

  adminList = async (request: FastifyRequest, reply: FastifyReply) => {
    const query = adminProductQuery.parse(request.query)
    return reply.send(productsResponse.parse(await this.service.list(query, true)))
  }
}
