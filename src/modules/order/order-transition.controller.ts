import type { FastifyReply, FastifyRequest } from 'fastify'
import { orderIdParam, orderTransitionInput } from '../../contracts/v1/schema'
import { OrderTransitionService } from './order-transition.service'

export class OrderTransitionController {
  constructor(private readonly service = new OrderTransitionService()) {}

  apply = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = orderIdParam.parse(request.params)
    const input = orderTransitionInput.parse(request.body)
    const result = await this.service.apply(id, request.user.userId, input)
    if (result.replayed) reply.header('Idempotency-Replayed', 'true')
    return reply.send(result)
  }
}
