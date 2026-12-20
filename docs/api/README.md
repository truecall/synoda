# API documentation

- Полная OpenAPI 3.1 схема: [openapi.json](./openapi.json) (генерируется из `synoda.main:app`).
- UI-контракт с примерами полей и всеми эндпоинтами: [frontend-contract.md](./frontend-contract.md).
- Интерактивная документация запущенного инстанса: `/api/docs` (Swagger UI, грузит статические ресурсы с jsdelivr; в закрытом контуре используйте JSON-схему локально).

Base URL: `/api/v1`. Аутентификация — HttpOnly cookie сессии; изменяющие запросы требуют `X-CSRF-Token`. Формат ошибок:

```json
{"error":{"code":"AI_NOT_CONFIGURED","message":"…","request_id":"req_…"}}
```

Перегенерировать схему после изменения маршрутов:

```bash
cd apps/api
uv run python - <<'PY'
import json, pathlib
from synoda.main import app
pathlib.Path('../../docs/api/openapi.json').write_text(
    json.dumps(app.openapi(), ensure_ascii=False, indent=2), encoding='utf-8'
)
PY
```

Некоторые ответы возвращаются как словари без строгих `response_model`, поэтому для деталей полей смотрите `frontend-contract.md` и `services/presenters.py`. Это сознательный компромисс скорости v0.1; при развитии API рекомендуется добавить типизированные response-модели и сгенерировать TypeScript-клиент.
