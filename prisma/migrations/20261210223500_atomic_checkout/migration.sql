CREATE TYPE "InventoryState" AS ENUM ('LegacyUntracked', 'Reserved', 'Committed', 'Released');

ALTER TABLE "orders"
  ADD COLUMN "inventoryState" "InventoryState" NOT NULL DEFAULT 'LegacyUntracked',
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "order_items"
  ADD COLUMN "sourceProductId" UUID,
  ADD COLUMN "sku" TEXT,
  ADD COLUMN "weightGrams" INTEGER,
  ADD COLUMN "currency" VARCHAR(3),
  ADD COLUMN "lineTotalMinor" BIGINT,
  ADD COLUMN "discountMinor" BIGINT;

ALTER TABLE "shipping_addresses"
  ADD COLUMN "deliveryMethod" VARCHAR(32),
  ADD COLUMN "cityRef" TEXT,
  ADD COLUMN "warehouseRef" TEXT,
  ADD COLUMN "deliveryChargeMode" VARCHAR(32);

CREATE TABLE "checkout_requests" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "key" UUID NOT NULL,
  "canonicalRequestHash" VARCHAR(64) NOT NULL,
  "orderId" UUID NOT NULL,
  "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "checkout_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "checkout_requests_orderId_key" ON "checkout_requests"("orderId");
CREATE UNIQUE INDEX "checkout_requests_userId_key_key" ON "checkout_requests"("userId", "key");
CREATE INDEX "checkout_requests_userId_completedAt_idx" ON "checkout_requests"("userId", "completedAt");
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checkout_requests" ADD CONSTRAINT "checkout_requests_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "order_events" (
  "id" UUID NOT NULL,
  "orderId" UUID NOT NULL,
  "actorId" UUID,
  "action" VARCHAR(32) NOT NULL,
  "fromStatus" "OrderStatus",
  "toStatus" "OrderStatus" NOT NULL,
  "operationId" UUID NOT NULL,
  "actionHash" VARCHAR(64) NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "order_events_operationId_key" ON "order_events"("operationId");
CREATE INDEX "order_events_orderId_createdAt_id_idx" ON "order_events"("orderId", "createdAt", "id");
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "orders" ADD CONSTRAINT "orders_revision_nonnegative_check" CHECK ("revision" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_new_minor_nonnegative_check"
  CHECK (("lineTotalMinor" IS NULL OR "lineTotalMinor" >= 0) AND ("discountMinor" IS NULL OR "discountMinor" >= 0));
