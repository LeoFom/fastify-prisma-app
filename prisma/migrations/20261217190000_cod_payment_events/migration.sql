CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "actionHash" VARCHAR(64) NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_events_amount_positive" CHECK ("amountMinor" > 0),
    CONSTRAINT "payment_events_currency_uah" CHECK ("currency" = 'UAH')
);

CREATE UNIQUE INDEX "payment_events_operationId_key" ON "payment_events"("operationId");
CREATE INDEX "payment_events_orderId_recordedAt_id_idx" ON "payment_events"("orderId", "recordedAt", "id");
CREATE UNIQUE INDEX "payment_events_one_cod_receipt_per_payment_idx" ON "payment_events"("paymentId");

ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
