# Coffeo: готовність до `dev` станом на 11.12.2026

`dev` API репозиторію пов'язаний із Render `coffeo-api`: `autoDeploy=checksPass`, а start command виконує `npm run db:deploy && npm start`. Тому оновлення `dev` запускає production міграції. `dev` web репозиторію створює Vercel preview; production branch у Vercel ще не підтверджено.

## Перевірені факти

- API `codex/c3-5-order-history` випереджає `dev` на 20 комітів і не має відставання. Кандидат: `66a7f41c5087eac112c11913a3d58c6cce99b0ad`.
- Web `codex/c3-5-order-history-ui` випереджає `dev` на 21 коміт і не має відставання. Кандидат: `a0827f5309167a89e7f05f4dea63c1e2a92cd950`.
- Neon `coffeo` має Free-план. У production `_prisma_migrations` містить 8 застосованих міграцій до `20260907160319_add_user_role`. Read-only підрахунок 11.12.2026 показав 0 рядків у `users`, `products`, `orders`, `order_items`, `cart_items`, `sessions`. Це стан на момент запиту, не гарантія на час релізу.
- API-кандидат має 9 нових міграцій. C3.3 і C3.5 CI на чистій PostgreSQL пройшли раніше. Новий `scripts/rehearse-upgrade.cjs` перевіряє шлях 8 → 17 міграцій із синтетичними USD order, item, cart і stock. Результат CI додати після запуску.

## Умови перед злиттям у `dev`

1. Успішний upgrade rehearsal та всі звичайні API/web/pair перевірки для точних SHA. Не рахувати незапущений CI успішним.
2. Безпосередньо перед злиттям повторити read-only підрахунок і журнал міграцій. Якщо з'являться записи, провести репетицію на копії поточної БД і перевірити збереження даних. Старий Neon `deployment-check` для цього непридатний: його Prisma ledger відсутній.
3. Підтвердити сумісність нового API зі старим production web під час rollout або випустити узгоджену пару; перевірити Vercel Production Branch і серверні env без розкриття значень. Підготувати точні SHA, backup/restore та rollback target у release manifest.
4. Злити API й web контрольовано як окреме релізне завдання, перевірити Render live/ready і Vercel preview/production за відповідним планом. На production не робити синтетичні покупки.

Checkout не готовий для реальних продажів: production quote має 503 до live перевірки Нової пошти, політика оплати доставки не погоджена, C4 повернення резерву й статуси не реалізовані. Злиття коду не означає увімкнення продажів. Квитки C4/C5 починати за окремим завданням.

Нову Neon гілку та платний ресурс для цієї перевірки не створювали: поточна production БД порожня, тому синтетичний upgrade у disposable PostgreSQL краще перевіряє збереження старих даних. При появі production даних цей висновок втрачає силу.

