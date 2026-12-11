import { FastifyReply, FastifyRequest } from 'fastify'
import { OrderService } from './order.service'
import { sendMappedError } from '../../shared/http/errors'

export class OrderController {
  constructor(private readonly service: OrderService) {}

  list = async (req: FastifyRequest, res: FastifyReply) => {
    try {
      return await this.service.list(req.user.userId)
    } catch (error) {
      return this.sendError(req, res, error)
    }
  }

  getById = async (req: FastifyRequest<{ Params: { id: string } }>, res: FastifyReply) => {
    try {
      return await this.service.getById(req.params.id, req.user.userId)
    } catch (error) {
      return this.sendError(req, res, error)
    }
  }

  private sendError(req: FastifyRequest, res: FastifyReply, error: unknown) {
    return sendMappedError(req, res, error)
  }
}
