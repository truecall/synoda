# Contributing

## Локальная разработка

Нужны Node.js 24+, Python 3.12+ (удобно `uv`), PostgreSQL 17, Docker (для тестовой БД).

```bash
# 1. Зависимости backend
cd apps/api
uv sync --extra dev

# 2. Тестовая БД
docker run -d --name synoda-dev-db \
  -e POSTGRES_USER=synoda -e POSTGRES_PASSWORD=synoda -e POSTGRES_DB=synoda_test \
  -p 127.0.0.1:55440:5432 postgres:17.12-alpine

# 3. Тесты и линт (Windows PowerShell варианты см. в README / CI)
SYNODA_TEST_DATABASE_URL=postgresql+asyncpg://synoda:synoda@127.0.0.1:55440/synoda_test \
  uv run pytest
uv run ruff check synoda tests
uv run ruff format --check synoda tests

# 4. Frontend
cd ../web
npm ci
npm run typecheck
npm run lint
npm run build
```

Для ручного запуска API и UI см. корневой [README](README.md#локальная-разработка).

## Правила

- Не коммитьте `infra/.env`, `.venv`, `node_modules`, дампы, логи, реальные переписки и ключи. Используйте только синтетические fixtures.
- Изменения схемы БД — только через новую Alembic-миграцию; не редактируйте уже применённые миграции без необходимости.
- Новый внешний write-инструмент добавляйте только через `services/actions.py` с явным риском, схемой аргументов, подтверждением и тестом на повтор/неизвестный результат.
- Соблюдайте workspace isolation: любой новый запрос/инструмент/фоновая задача должны проверять workspace.
- Не логируйте тела писем, секреты, токены и ответы провайдеров целиком.
- Python: ruff (line length 120, E501 отключён), форматирование обязательно. TypeScript: strict, без необоснованных `any`.
- Тесты: unit для парсинга/правил/крипто; integration для API/БД/агента/согласований; не подключайте живые внешние сервисы в CI.
- Коммиты — небольшими логическими порциями; PR должен проходить CI и обновлять `CHANGELOG.md`/документацию при изменении поведения.

## Безопасность

См. [SECURITY.md](SECURITY.md). Уязвимости не публикуйте в issue.
