# Coffeo C2.1 — серіалізація товару

Гілка `codex/c2-1-product-serializer` спирається на API C1.5. `/v1/products`, `/v1/products/:id` та `/v1/products/slug/:slug` повертають лише `ProductDTO`, який перевіряє Zod. Ці маршрути вже читають потрібні `coffeeDetails` і `flavorNotes`, не серіалізують Prisma row безпосередньо й приховують неактивні товари. Старі `/products/*` лишаються сумісними з чинним UI до C2.5; вони ще повертають стару форму даних.

DTO містить точну ціну в копійках `priceMinor`, збережену валюту, `isActive`, `stockQuantity`, `availableForPurchase`, `revision`, дати ISO та `coffeeDetails: null` або повний об'єкт. `availableForPurchase` означає `isActive && stockQuantity > 0`; це стан для відображення, а не перевірка можливості купівлі в checkout. Історичну валюту USD не перейменовано на UAH. Реальний перехід цін і перевірки кошика/замовлення належать наступним квиткам.

Міграція `20261130120000_product_revision` додає `revision INTEGER NOT NULL DEFAULT 0`. Наявні товари починають з нуля. Старий ProductRepository збільшує revision при кожному PATCH; C2.2 додасть перевірку очікуваної revision, атомарні вкладені записи та контроль конфліктів. Міграцію перевірено на одноразовій PostgreSQL у CI; production БД не змінюється цим квитком.

API-репозиторій лишається власником схеми. `openapi/coffeo.v1.json` генерується зі `src/contracts/v1/schema.ts`; фронтенд зберігає точну копію схеми й SHA у contract lock. Зміни API та web слід перевіряти парою перед релізом.
