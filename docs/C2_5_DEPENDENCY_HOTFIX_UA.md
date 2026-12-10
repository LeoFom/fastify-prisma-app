# C2.5 — оновлення залежностей для CI

10.12.2026 під час C2.5 frontend CI виявлено нові advisory у транзитивних залежностях API та web: [cross-spawn GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) (high, виправлено у 7.1.1) і [minimatch GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) (low, виправлено у 11.0.10). Попередній pin cross-spawn 7.1.0 вже не достатній.

Застосовано точкові npm overrides: cross-spawn 7.1.1 для всіх споживачів і minimatch 11.0.10 лише для `@typescript-eslint/typescript-estree`. Старий minimatch 3.x інших пакетів не замінювався. Lockfile треба перевірити через `npm ci`, `npm audit --audit-level=high`, lint/typecheck/build та CI; у production деплой цей документ не запускає.

`ts-node-dev` використовувався тільки локальним `dev` script і тягнув застарілі `rimraf`/`glob` із moderate advisory без виправлення в цьому ланцюгу. Його прибрано; `tsx watch`, який уже був у devDependencies, запускає локальний сервер. Історичний звіт C0.2 не переписується.
