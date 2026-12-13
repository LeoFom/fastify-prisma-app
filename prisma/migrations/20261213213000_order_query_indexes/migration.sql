CREATE INDEX "orders_user_placed_id_idx" ON "orders"("userId", "placedAt" DESC, "id" DESC);
CREATE INDEX "orders_status_placed_id_idx" ON "orders"("status", "placedAt" DESC, "id" DESC);
CREATE INDEX "orders_placed_id_idx" ON "orders"("placedAt" DESC, "id" DESC);
