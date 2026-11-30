import { FastifyInstance } from 'fastify'
import { AuthController } from './auth.controller'
import { authMiddleware } from '../../shared/plugins/auth'
import { authRateLimit } from './auth-rate-limit'

const authController = new AuthController()

export async function authRoutes(app: FastifyInstance) {
  const rateLimit = authRateLimit()

  app.get(
    '/me',
    {
      preHandler: authMiddleware,
    },
    authController.me,
  )

  app.post('/register', { preHandler: rateLimit.register }, authController.register)

  app.post('/log-in', { preHandler: rateLimit.login }, authController.login)

  app.post('/logout', authController.logout)

  app.post('/refresh', { preHandler: rateLimit.refresh }, authController.refresh)
}
