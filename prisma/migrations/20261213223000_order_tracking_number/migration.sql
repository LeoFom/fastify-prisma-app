ALTER TABLE "shipping_addresses" ADD COLUMN "trackingNumber" VARCHAR(14);
CREATE UNIQUE INDEX "shipping_addresses_trackingNumber_key" ON "shipping_addresses"("trackingNumber");
