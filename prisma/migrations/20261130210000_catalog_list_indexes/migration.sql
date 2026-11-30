CREATE INDEX "products_isActive_createdAt_id_idx"
ON "products"("isActive", "createdAt", "id");

CREATE INDEX "products_isActive_price_id_idx"
ON "products"("isActive", "price", "id");

CREATE INDEX "products_category_createdAt_id_idx"
ON "products"("category", "createdAt", "id");

CREATE INDEX "products_createdAt_id_idx"
ON "products"("createdAt", "id");
