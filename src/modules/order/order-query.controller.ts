import type { FastifyReply, FastifyRequest } from 'fastify'
import { adminOrderListQuery, orderIdParam, orderListQuery } from '../../contracts/v1/schema'
import { OrderQueryService } from './order-query.service'

export class OrderQueryController {
  constructor(private readonly service = new OrderQueryService()) {}

  codReceiptsSummary = async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await this.service.codReceiptsSummary())
  }

  listCustomer = async (request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(
      await this.service.listCustomer(request.user.userId, orderListQuery.parse(request.query)),
    )
  }

  listAdmin = async (request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await this.service.listAdmin(adminOrderListQuery.parse(request.query)))
  }

  getCustomer = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = orderIdParam.parse(request.params)
    return reply.send(await this.service.getCustomer(id, request.user.userId))
  }

  getAdmin = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = orderIdParam.parse(request.params)
    return reply.send(await this.service.getAdmin(id))
  }
}
