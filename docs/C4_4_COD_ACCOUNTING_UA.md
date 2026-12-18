# C4.4 — облік отриманої COD-оплати

## Реалізація

Адміністратор викликає `POST /v1/admin/orders/:id/actions` з `action: "confirmCodPayment"`, `operationId`, `expectedRevision` і `amountMinor`. API приймає дію лише для `Delivered` з `Committed` inventory, валютою `UAH`, `Cash/Pending` payment і повним збігом введеної суми з Order.totalAmount та Payment.amount. Дія не підтримує часткову оплату, довільний статус або оплату онлайн. `deliver` самостійно не змінює Payment.

Транзакція блокує Order і Payment, перевіряє ревізію, ставить Payment.Paid/paidAt, збільшує Order.revision і створює OrderEvent та PaymentEvent з автором, сумою, валютою, часом і operationId. Унікальні індекси не допускають другого підтвердженого COD-надходження для одного Payment. Повтор того самого operationId і тіла повертає `replayed=true`; інше тіло або нова спроба після оплати дає 409.

`GET /v1/admin/cod-receipts/summary` сумує тільки PaymentEvent у UAH і повертає суму рядком у копійках, щоб сукупна виручка не втратила точність JavaScript Number. Pending і Cancelled не створюють PaymentEvent, тому до цього показника не входять. Показник — **підтверджені COD-надходження до повернень**, а не бухгалтерський чистий дохід. Refund/сторно та рознесення платежу після повернення — окремий квиток; не слід змінювати Paid на Refunded без журналу зворотної операції.

## Межі та перевірки

Синтетичний тест перевіряє 401/403, невірну ревізію, суму, валюту, метод, Pending/Cancelled, одноразовість події та повтор operationId. Міграція `20261217190000_cod_payment_events` додає таблицю й обмеження без переписування історичних платежів. Історичні Paid без PaymentEvent не включені до нового COD-підсумку; їх не можна мовчки вважати підтвердженими надходженнями.

Локально пройшли Prisma validate, TypeScript typecheck, lint змінених файлів, format gate та contract check. Інтеграційний тест локально не запускався: наявна `.env.test` вказує на Neon, а не на одноразову localhost PostgreSQL. [API CI](https://github.com/LeoFom/fastify-prisma-app/actions/runs/50132463376) і [browser → BFF → API pair CI](https://github.com/LeoFom/coffee-shop/actions/runs/50133249139) пройшли на ізольованій PostgreSQL. Production Render/Neon і `dev` не змінювалися.
