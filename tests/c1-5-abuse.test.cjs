const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { BoundedRateLimiter } = require('../dist/modules/auth/auth-rate-limit')
const {
  loginSchema,
  newPasswordSchema,
  registerSchema,
} = require('../dist/modules/auth/auth.schema')
const { buildApp } = require('../dist/app')
const { prisma } = require('../dist/config/prisma')

test('C1.5: counters expire and remain bounded under unique keys', () => {
  let now = 0
  const limiter = new BoundedRateLimiter(2, () => now)
  const rule = { max: 2, windowMs: 10_000 }
  assert.equal(limiter.consume('a', rule), 0)
  assert.equal(limiter.consume('a', rule), 0)
  assert.equal(limiter.consume('a', rule), 10)
  now = 9_001
  assert.equal(limiter.consume('a', rule), 1)
  now = 10_000
  assert.equal(limiter.consume('a', rule), 0)
  limiter.consume('b', rule)
  limiter.consume('c', rule)
  assert.equal(limiter.size(), 2)
})

test('C1.5: new passwords enforce bcrypt byte limit without changing legacy login', () => {
  assert.equal(newPasswordSchema.safeParse('long-passphrase-123').success, true)
  assert.equal(newPasswordSchema.safeParse(' '.repeat(12)).success, false)
  assert.equal(newPasswordSchema.safeParse('é'.repeat(37)).success, false)
  assert.equal(
    registerSchema.safeParse({ email: 'a@example.test', password: 'short' }).success,
    false,
  )
  assert.equal(loginSchema.safeParse({ email: 'a@example.test', password: 'old' }).success, true)
})

test('C1.5: per-email login, per-session refresh and global register return 429', async () => {
  assert.equal(process.env.NODE_ENV, 'test', 'Only an isolated test database may be used')
  const original = Object.fromEntries(
    ['AUTH_LOGIN_MAX', 'AUTH_REFRESH_MAX', 'AUTH_REGISTER_MAX'].map((key) => [
      key,
      process.env[key],
    ]),
  )
  process.env.AUTH_LOGIN_MAX = '2'
  process.env.AUTH_REFRESH_MAX = '2'
  process.env.AUTH_REGISTER_MAX = '2'
  const app = buildApp()
  const email = `limit-${randomUUID()}@example.test`
  const password = 'Synthetic-passphrase-123'
  const baseHeaders = { 'x-coffeo-api-key': process.env.INTERNAL_API_KEY }
  const inject = (url, payload, extraHeaders = {}) =>
    app.inject({ method: 'POST', url, headers: { ...baseHeaders, ...extraHeaders }, payload })
  try {
    const registered = await inject('/auth/register', { email, password })
    assert.equal(registered.statusCode, 201, registered.body)
    const invalidRegister = await inject('/auth/register', { email: 'invalid' })
    assert.equal(invalidRegister.statusCode, 400)
    const registerBlocked = await inject(
      '/auth/register',
      { email: 'different@example.test', password },
      { 'x-forwarded-for': '203.0.113.55' },
    )
    assert.equal(registerBlocked.statusCode, 429)
    assert.equal(registerBlocked.json().error.code, 'RATE_LIMITED')
    assert.ok(Number(registerBlocked.headers['retry-after']) > 0)

    for (const value of [email.toUpperCase(), `  ${email}  `]) {
      const failed = await inject('/auth/log-in', { email: value, password: 'wrong-password' })
      assert.equal(failed.statusCode, 401)
    }
    const loginBlocked = await inject(
      '/auth/log-in',
      { email, password },
      { 'x-forwarded-for': '198.51.100.88' },
    )
    assert.equal(loginBlocked.statusCode, 429)
    assert.equal(loginBlocked.json().error.code, 'RATE_LIMITED')
    assert.ok(Number(loginBlocked.headers['retry-after']) > 0)
    const otherLogin = await inject('/auth/log-in', {
      email: `other-${randomUUID()}@example.test`,
      password,
    })
    assert.equal(otherLogin.statusCode, 401, 'Another email must not share the blocked bucket')

    const loginApp = buildApp()
    try {
      const login = await loginApp.inject({
        method: 'POST',
        url: '/auth/log-in',
        headers: baseHeaders,
        payload: { email, password },
      })
      assert.equal(login.statusCode, 200, login.body)
      const cookie = login.cookies.map((item) => `${item.name}=${item.value}`).join('; ')
      for (let index = 0; index < 2; index++) {
        const refreshed = await loginApp.inject({
          method: 'POST',
          url: '/auth/refresh',
          headers: { ...baseHeaders, cookie, 'x-forwarded-for': `192.0.2.${index + 1}` },
        })
        assert.equal(refreshed.statusCode, 200, refreshed.body)
      }
      const refreshBlocked = await loginApp.inject({
        method: 'POST',
        url: '/auth/refresh',
        headers: { ...baseHeaders, cookie },
      })
      assert.equal(refreshBlocked.statusCode, 429)
      assert.equal(refreshBlocked.json().error.code, 'RATE_LIMITED')
      assert.ok(Number(refreshBlocked.headers['retry-after']) > 0)
    } finally {
      await loginApp.close()
    }
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await prisma.user.deleteMany({ where: { email } })
    await app.close()
    await prisma.$disconnect()
  }
})
