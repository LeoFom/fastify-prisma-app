import { createHmac } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { readRuntimeEnv } from '../../config/runtime-env'
import { sendMappedError } from '../../shared/http/errors'
import { verifyRefresh } from './session-tokens'
import { loginSchema } from './auth.schema'

type Bucket = { count: number; resetAt: number }
type Rule = { max: number; windowMs: number }

export class BoundedRateLimiter {
  private readonly buckets = new Map<string, Bucket>()
  private attempts = 0

  constructor(
    private readonly maxKeys = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  consume(key: string, rule: Rule): number {
    const now = this.now()
    if (++this.attempts % 256 === 0 || this.buckets.size >= this.maxKeys) this.prune(now)
    const prior = this.buckets.get(key)
    if (!prior || prior.resetAt <= now) {
      if (!prior && this.buckets.size >= this.maxKeys) {
        const oldest = this.buckets.keys().next().value
        if (oldest !== undefined) this.buckets.delete(oldest)
      }
      this.buckets.set(key, { count: 1, resetAt: now + rule.windowMs })
      return 0
    }
    if (prior.count >= rule.max) return Math.max(1, Math.ceil((prior.resetAt - now) / 1000))
    prior.count += 1
    return 0
  }

  size(): number {
    return this.buckets.size
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key)
    }
  }
}

export function authRateLimit() {
  const env = readRuntimeEnv()
  const loginLimiter = new BoundedRateLimiter()
  const refreshLimiter = new BoundedRateLimiter()
  const registerLimiter = new BoundedRateLimiter(1)
  const hmac = (scope: string, value: string) =>
    createHmac('sha256', env.COOKIE_SECRET)
      .update(`coffeo-rate-limit:${scope}:`)
      .update(value)
      .digest('hex')
  const loginRule = { max: env.AUTH_LOGIN_MAX, windowMs: env.AUTH_LOGIN_WINDOW_SECONDS * 1000 }
  const refreshRule = {
    max: env.AUTH_REFRESH_MAX,
    windowMs: env.AUTH_REFRESH_WINDOW_SECONDS * 1000,
  }
  const registerRule = {
    max: env.AUTH_REGISTER_MAX,
    windowMs: env.AUTH_REGISTER_WINDOW_SECONDS * 1000,
  }

  const enforce = async (
    request: FastifyRequest,
    reply: FastifyReply,
    limiter: BoundedRateLimiter,
    key: string,
    rule: Rule,
  ) => {
    const retryAfter = limiter.consume(key, rule)
    if (retryAfter === 0) return
    reply.header('retry-after', String(retryAfter))
    await sendMappedError(request, reply, { statusCode: 429 })
  }

  return {
    async login(request: FastifyRequest, reply: FastifyReply) {
      const parsed = loginSchema.safeParse(request.body)
      if (!parsed.success) return
      await enforce(request, reply, loginLimiter, hmac('login', parsed.data.email), loginRule)
    },
    async register(request: FastifyRequest, reply: FastifyReply) {
      await enforce(request, reply, registerLimiter, 'register:global', registerRule)
    },
    async refresh(request: FastifyRequest, reply: FastifyReply) {
      const token = request.cookies.refreshToken
      if (!token || token.length > 4096) return
      let sid: string
      try {
        sid = verifyRefresh(token).sid
      } catch {
        // Invalid tokens cannot claim another session's bucket. Controller returns 401.
        return
      }
      await enforce(request, reply, refreshLimiter, hmac('refresh', sid), refreshRule)
    },
  }
}
