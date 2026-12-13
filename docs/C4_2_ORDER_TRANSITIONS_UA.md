# C4.2 — переходи статусів замовлення

Реалізовано `POST /v1/admin/orders/:id/actions`: `accept`, `cancel`, `ship`, `deliver`. Fastify перевіряє сесію та актуальну роль Admin. Вхід містить `expectedRevision` і UUID `operationId`; довільний `status` клієнт не встановлює. Повтор однакової дії повертає `replayed=true`, інша дія з тим самим ID отримує 409.

Транзакція блокує рядок Order, перевіряє ревізію та дозволений перехід. Скасування Pending/Processing для `Reserved` перевіряє окремий Reserve movement для кожного товару, блокує товари в порядку UUID, повертає кількість рівно один раз і записує Release movement та OrderEvent. Для `LegacyUntracked` скасування не збільшує stock. Відправлення змінює `Reserved` на `Committed` без повторного списання; після відправлення звичайне скасування заборонене. `PaymentStatus` не змінюється до C4.4.

Для ручного `ship` потрібні заповнені НП refs та номер ЕН у форматі 14 цифр. Номер зберігається структуровано й унікальний. Формат відповідає [довідці продавця Prom](https://support.prom.ua/hc/uk/articles/360005123917-%D0%94%D0%BE%D1%81%D1%82%D0%B0%D0%B2%D0%BA%D0%B0-%D0%9D%D0%BE%D0%B2%D0%B0-%D0%BF%D0%BE%D1%88%D1%82%D0%B0); перевірка існування накладної в провайдера ще не реалізована. Менеджер має вводити номер уже оформленої ЕН. Жодного запиту на створення або купівлю доставки API не робить.

## Перевірки й відкриті пункти

Синтетичний PostgreSQL тест перевіряє 401/403, валідацію, повтор і колізію operationId, одноразовий release, конфлікт ревізії, недозволений cancel після Shipped, LegacyUntracked без credit, rollback без Reserve evidence, два конкурентні однакові cancel та SQL lock timeout як 503. Локальні lint, format, typecheck, Prisma validate, контракт і build пройшли. [Перший API CI](https://github.com/LeoFom/fastify-prisma-app/actions/runs/49168059649) пройшов; додаткове виправлення lock timeout перевіряється окремим CI. Production не змінювалася.

- BFF ще потребує синхронізації нового контракту; C4.1 web-копія відповідає лише C4.1 API. Не перемикати web на C4.2 API без оновлення.
- C4.3 менеджерський UI, C4.4 COD accounting, C4.5 сторінка покупця та C5 live НП залишаються окремими роботами.
- Для production потрібні окремий релізний план, backup/rollback і перевірка міграції. Push `dev` міг би змінити Render та БД, тому C4.2 готується тільки в `codex/*`.
