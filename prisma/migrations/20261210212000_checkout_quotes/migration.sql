CREATE TABLE "checkout_quotes" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "cartRevision" INTEGER NOT NULL,
    "pricingFingerprint" VARCHAR(64) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "subtotalMinor" BIGINT NOT NULL,
    "discountMinor" BIGINT NOT NULL,
    "shippingMinor" BIGINT NOT NULL,
    "totalMinor" BIGINT NOT NULL,
    "deliveryChargeMode" VARCHAR(32) NOT NULL,
    "itemsSnapshot" JSONB NOT NULL,
    "deliverySnapshot" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "checkout_quotes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "checkout_quotes_userId_expiresAt_idx" ON "checkout_quotes"("userId", "expiresAt");
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_nonnegative_totals_check"
CHECK ("subtotalMinor" >= 0 AND "discountMinor" >= 0 AND "shippingMinor" >= 0 AND "totalMinor" >= 0);
