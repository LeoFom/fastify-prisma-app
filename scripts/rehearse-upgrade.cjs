/* Rehearse the deployed eight-migration baseline against disposable CI PostgreSQL. */
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { Client } = require('pg')

const root = path.resolve(__dirname, '..')
const migrationRoot = path.join(root, 'prisma', 'migrations')
const baselineHead = '20260907160319_add_user_role'
const url = process.env.DIRECT_URL || process.env.DATABASE_URL

if (process.env.NODE_ENV !== 'test' || !url) {
  throw new Error('Upgrade rehearsal requires NODE_ENV=test and a disposable database')
}
const target = new URL(url)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/coffeo') {
  throw new Error('Upgrade rehearsal is restricted to the local coffeo test database')
}

const migrationNames = fs
  .readdirSync(migrationRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
const baselineNames = migrationNames.filter((name) => name <= baselineHead)
assert.equal(baselineNames.length, 8, 'Production baseline changed')
assert.equal(migrationNames.length, 20, 'Review the rehearsal when migrations change')

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coffeo-upgrade-'))
const temporaryMigrations = path.join(temporaryRoot, 'migrations')
fs.mkdirSync(temporaryMigrations)
fs.copyFileSync(
  path.join(migrationRoot, 'migration_lock.toml'),
  path.join(temporaryMigrations, 'migration_lock.toml'),
)
for (const name of baselineNames) {
  fs.cpSync(path.join(migrationRoot, name), path.join(temporaryMigrations, name), {
    recursive: true,
  })
}
const temporaryConfig = path.join(temporaryRoot, 'prisma.config.ts')
fs.writeFileSync(
  temporaryConfig,
  `export default { schema: ${JSON.stringify(path.join(root, 'prisma', 'schema.prisma'))}, migrations: { path: ${JSON.stringify(temporaryMigrations)} }, datasource: { url: process.env.DIRECT_URL || process.env.DATABASE_URL } };\n`,
)

function deploy(config) {
  const cli = path.join(path.dirname(require.resolve('prisma/package.json')), 'build', 'index.js')
  const result = spawnSync(process.execPath, [cli, 'migrate', 'deploy', '--config', config], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `Prisma migrate deploy failed for ${config}`)
}

async function main() {
  const userId = randomUUID()
  const productId = randomUUID()
  const cartItemId = randomUUID()
  const orderId = randomUUID()
  const orderItemId = randomUUID()
  const client = new Client({ connectionString: url })
  try {
    deploy(temporaryConfig)
    await client.connect()
    await client.query(
      'INSERT INTO users (id, email, "passwordHash", "updatedAt") VALUES ($1, $2, $3, NOW())',
      [userId, 'upgrade-fixture@example.invalid', 'synthetic-hash'],
    )
    await client.query(
      'INSERT INTO products (id, slug, name, category, price, currency, "stockQuantity", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())',
      [productId, 'upgrade-fixture', 'Synthetic coffee', 'Coffee', '23.49', 'USD', 5],
    )
    await client.query(
      'INSERT INTO cart_items (id, "userId", "productId", quantity, "priceAtAdding", currency, "updatedAt") VALUES ($1, $2, $3, 1, $4, $5, NOW())',
      [cartItemId, userId, productId, '23.49', 'USD'],
    )
    await client.query(
      'INSERT INTO orders (id, "userId", "orderNumber", status, email, "subtotalAmount", "totalAmount", currency, "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())',
      [
        orderId,
        userId,
        `UPGRADE-${orderId}`,
        'Pending',
        'upgrade-fixture@example.invalid',
        '23.49',
        '23.49',
        'USD',
      ],
    )
    await client.query(
      'INSERT INTO order_items (id, "orderId", "productId", "productName", "productSlug", category, "unitPrice", quantity) VALUES ($1, $2, $3, $4, $5, $6, $7, 1)',
      [orderItemId, orderId, productId, 'Synthetic coffee', 'upgrade-fixture', 'Coffee', '23.49'],
    )

    deploy(path.join(root, 'prisma.config.ts'))
    const ledger = await client.query(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
    )
    assert.deepEqual(
      ledger.rows.map((row) => row.migration_name),
      migrationNames,
    )
    const order = await client.query(
      'SELECT status, "inventoryState", "subtotalAmount", "totalAmount", currency, revision FROM orders WHERE id = $1',
      [orderId],
    )
    assert.deepEqual(order.rows[0], {
      status: 'Pending',
      inventoryState: 'LegacyUntracked',
      subtotalAmount: '23.49',
      totalAmount: '23.49',
      currency: 'USD',
      revision: 0,
    })
    const items = await client.query(
      'SELECT "productName", "unitPrice", quantity FROM order_items WHERE id = $1',
      [orderItemId],
    )
    assert.deepEqual(items.rows[0], {
      productName: 'Synthetic coffee',
      unitPrice: '23.49',
      quantity: 1,
    })
    const cart = await client.query('SELECT revision FROM carts WHERE "userId" = $1', [userId])
    assert.equal(cart.rows.length, 1)
    assert.equal(cart.rows[0].revision, 0)
    const stock = await client.query(
      'SELECT kind, delta, "balanceAfter" FROM stock_movements WHERE "productId" = $1',
      [productId],
    )
    assert.deepEqual(stock.rows, [{ kind: 'Baseline', delta: 5, balanceAfter: 5 }])
    const orderIndexes = await client.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'orders' AND indexname = ANY($1::text[]) ORDER BY indexname`,
      [['orders_placed_id_idx', 'orders_status_placed_id_idx', 'orders_user_placed_id_idx']],
    )
    assert.deepEqual(
      orderIndexes.rows.map((row) => row.indexname),
      ['orders_placed_id_idx', 'orders_status_placed_id_idx', 'orders_user_placed_id_idx'],
    )
    const paymentEvents = await client.query(
      `SELECT to_regclass('public.payment_events') AS table_name, (SELECT COUNT(*)::int FROM payment_events) AS event_count`,
    )
    assert.equal(paymentEvents.rows[0].table_name, 'payment_events')
    assert.equal(paymentEvents.rows[0].event_count, 0)

    await client.query('BEGIN')
    await assert.rejects(
      client.query('DELETE FROM users WHERE id = $1', [userId]),
      (error) => error.code === '23503',
    )
    await client.query('ROLLBACK')

    await client.query('DELETE FROM order_items WHERE id = $1', [orderItemId])
    await client.query('DELETE FROM orders WHERE id = $1', [orderId])
    await client.query('DELETE FROM cart_items WHERE id = $1', [cartItemId])
    await client.query('DELETE FROM stock_movements WHERE "productId" = $1', [productId])
    await client.query('DELETE FROM carts WHERE "userId" = $1', [userId])
    await client.query('DELETE FROM users WHERE id = $1', [userId])
    await client.query('DELETE FROM products WHERE id = $1', [productId])
    console.log('Upgrade rehearsal passed: 8 existing + 12 pending migrations, history preserved')
  } finally {
    await client.end().catch(() => {})
    fs.rmSync(temporaryRoot, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
