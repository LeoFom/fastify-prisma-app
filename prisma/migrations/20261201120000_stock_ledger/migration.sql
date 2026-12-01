CREATE TYPE "StockMovementKind" AS ENUM ('Baseline', 'ManualAdjustment', 'Reserve', 'Release');

CREATE TABLE "stock_movements" (
  "id" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "orderId" UUID,
  "actorId" UUID,
  "kind" "StockMovementKind" NOT NULL,
  "delta" INTEGER NOT NULL,
  "balanceAfter" INTEGER NOT NULL,
  "movementKey" TEXT NOT NULL,
  "manualOperationId" UUID,
  "actionHash" TEXT,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_movements_balance_nonnegative" CHECK ("balanceAfter" >= 0),
  CONSTRAINT "stock_movements_manual_shape" CHECK (
    ("kind" = 'ManualAdjustment' AND "actorId" IS NOT NULL AND "manualOperationId" IS NOT NULL AND "actionHash" IS NOT NULL AND "reason" IS NOT NULL AND "delta" <> 0)
    OR ("kind" <> 'ManualAdjustment' AND "manualOperationId" IS NULL)
  )
);

CREATE UNIQUE INDEX "stock_movements_movementKey_key" ON "stock_movements"("movementKey");
CREATE UNIQUE INDEX "stock_movements_manualOperationId_key" ON "stock_movements"("manualOperationId");
CREATE INDEX "stock_movements_productId_createdAt_id_idx" ON "stock_movements"("productId", "createdAt", "id");
CREATE INDEX "stock_movements_orderId_idx" ON "stock_movements"("orderId");
CREATE INDEX "stock_movements_actorId_idx" ON "stock_movements"("actorId");

ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "products" ADD CONSTRAINT "products_stock_nonnegative" CHECK ("stockQuantity" >= 0);
ALTER TABLE "products" ADD CONSTRAINT "products_price_nonnegative" CHECK ("price" >= 0);

-- Historical stock was not tracked. Capture it once as an opening balance;
-- older orders remain LegacyUntracked and cannot be reconstructed from this row.
INSERT INTO "stock_movements" ("id", "productId", "kind", "delta", "balanceAfter", "movementKey", "reason")
SELECT gen_random_uuid(), "id", 'Baseline', "stockQuantity", "stockQuantity", 'baseline:' || "id"::text, 'Migration opening balance'
FROM "products";
