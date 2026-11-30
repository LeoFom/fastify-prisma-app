import type { FastifyReply, FastifyRequest } from 'fastify'
import {
  productResponse,
  productCreateInput,
  productIdParam,
  productPatchInput,
} from '../../contracts/v1/schema'
import { toProductDTO } from '../../contracts/v1/mappers'
import { ProductWriteService } from './product-write.service'

export class ProductWriteController {
  constructor(private readonly service = new ProductWriteService()) {}

  create = async (request: FastifyRequest, reply: FastifyReply) => {
    const input = productCreateInput.parse(request.body)
    const product = await this.service.create(input)
    return reply.code(201).send(productResponse.parse({ data: toProductDTO(product) }))
  }

  patch = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = productIdParam.parse(request.params)
    const input = productPatchInput.parse(request.body)
    const product = await this.service.patch(id, input)
    return reply.send(productResponse.parse({ data: toProductDTO(product) }))
  }
}
