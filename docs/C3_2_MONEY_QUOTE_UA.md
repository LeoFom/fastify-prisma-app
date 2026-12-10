# C3.2 — гроші та quote

Гілка `codex/c3-2-money-quote` спирається на перевірену C3.1. `shared/money/money.ts` перетворює Decimal на копійки без `Number * 100`, множить на кількість через BigInt і відхиляє суми понад межу чинного `Order Decimal(10,2)`. Весь новий quote — тільки UAH; знижка до кроку 10 дорівнює 0. Доставка оплачується отримувачем перевізнику окремо: `shippingMinor=0`, `deliveryChargeMode=recipient_pays_carrier`, `carrierEstimateMinor=null`. Це ще потребує підтвердження власника перед публічним релізом.

`POST /v1/checkout/quotes` приймає лише `cartRevision` і типізовані посилання доставки. API перевіряє сесію, поза транзакцією перевіряє доставку, у транзакції блокує Cart, звіряє revision, максимум 50 позицій, кількість 1–99, активність, валюту, запас і ціни. Quote не резервує товар. Результат і snapshot рядків/доставки зберігаються в `checkout_quotes` на 10 хвилин; fingerprint містить відсортовані productId/quantity/price/currency та політику/посилання доставки, але не залишок. Сервер не приймає клієнтські ціни, знижки чи валюту.

Для C3.2 існує **тільки синтетичний test adapter** Нової пошти: пара `synthetic-city` / `synthetic-warehouse` при `NODE_ENV=test`. У production маршрут повертає 503 `DELIVERY_UNAVAILABLE` **до будь-якого запису**. Реальна перевірка city↔warehouse, актуальність довідника, відмови провайдера й умови перевезення — C5.2. Сторінка checkout залишається вимкненою до C3.3–C3.5.

`assertQuoteCurrentInTransaction` призначений для C3.3: після блокування Cart повторно перевіряє власника, TTL, revision, товар, запас і fingerprint перед будь-яким списанням. Зміна ціни чи архівація повертає 409 `QUOTE_CHANGED`; нестача — 409 `OUT_OF_STOCK`. У C3.2 це перевірено окремо, але **атомарний checkout і відновлення після timeout ще не реалізовані**. Старий POST `/orders` залишається вимкненим.

Міграція додає лише тимчасові `checkout_quotes`; виконані міграції не змінено. Чистий CI з PostgreSQL не замінює rehearsal на копії фактичної бази, backup і release/rollback перевірку. У `dev` та production цей квиток не зливається автоматично.
