# Развёртывание и эксплуатация на Debian 13

Целевая среда: чистый сервер Debian 13 (trixie), Docker Engine + Compose plugin, root/sudo, 2 vCPU / 4 ГБ RAM минимум, рекомендуется 4 vCPU / 8 ГБ. Наружу публикуются только 80/tcp и 443/tcp.

## 1. Подготовка DNS и сервера

1. Создайте A (и при необходимости AAAA) запись домена, например `synoda.example.com`, указывающую на публичный IP сервера. Дождитесь обновления DNS: `dig +short synoda.example.com`.
2. Убедитесь, что порты 80 и 443 не заняты другим веб-сервером: `sudo ss -lntp | grep -E ':(80|443)\b'`.
3. Откройте 80/443 в облачном firewall/security group. Если используется UFW, `deploy.sh` сам добавит правила, когда UFW уже активен.
## 2. Запуск

### Полностью под ключ на пустом сервере

Нужны только root/sudo и `curl`. DNS-запись и открытые 80/443 должны быть готовы заранее.

```bash
sudo apt-get update && sudo apt-get install -y curl
sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/truecall/synoda/main/infra/bootstrap.sh)"
```

`infra/bootstrap.sh` установит `git`, `ca-certificates`, `curl`, `openssl`, `gnupg`, склонирует репозиторий в `/opt/synoda` (при повторном запуске обновит его до `main`) и вызовет `infra/deploy.sh` с тем же терминалом — интерактивные вопросы о домене и владельце работают.

### Если репозиторий уже склонирован

```bash
cd /opt/synoda
sudo ./infra/deploy.sh
```

Скрипт идемпотентен и:

- проверит Debian, установит Docker Engine и Compose plugin из официального репозитория Docker для Debian;
- создаст swap 2 ГБ на сервере с RAM ≤ 6 ГБ, если активного swap ещё нет (отключается `SYNODA_CREATE_SWAP=false`, размер — `SYNODA_SWAP_SIZE_MB`);
- создаст `infra/.env` с правами `600`, сгенерирует `POSTGRES_PASSWORD`, `SYNODA_SECRET_KEY`, `SYNODA_ENCRYPTION_KEY`;
- запросит домен, email владельца, пароль (Enter — сгенерировать) и отображаемое имя;
- соберёт образы, применит миграции Alembic, создаст владельца и два пространства («Работа», «Личное») с синтетическими демо-данными;
- запустит `db`, `api`, `worker`, `scheduler`, `web` (Caddy + React PWA);
- дождётся healthcheck API и попробует публичный HTTPS health URL;
- установит systemd-таймер `synoda-backup.timer` на 03:30 с `Persistent=true`.

Неинтерактивный режим (например, для автоматизации) — переменные перед запуском:

```bash
sudo SYNODA_DOMAIN=synoda.example.com \
  SYNODA_ADMIN_EMAIL=owner@example.com \
  SYNODA_ADMIN_PASSWORD='надёжный-пароль-не-короче-12' \
  SYNODA_ADMIN_NAME='Имя Владельца' \
  ./infra/deploy.sh
```

Пароль не должен содержать одинарную кавычку/перевод строки (ограничение генератора `.env`). Если `ADMIN_PASSWORD` не задан в неинтерактивном режиме, он будет сгенерирован и показан один раз в конце вывода. После первого запуска входите под `SYNODA_BOOTSTRAP_EMAIL`; пароль хранится в `infra/.env` (root, 0600). Его можно сменить в интерфейсе: **Настройки → Безопасность**.

## 3. Проверка после развёртывания

```bash
cd /opt/synoda
docker compose --env-file infra/.env -f infra/compose.yaml ps
curl -fsS https://synoda.example.com/api/v1/health/live
curl -fsS https://synoda.example.com/api/v1/health/ready
docker compose --env-file infra/.env -f infra/compose.yaml logs --tail=100 api worker scheduler web
```

Ожидаемо: 5 контейнеров `running`, у `db` и `api` — `healthy`; откройте `https://synoda.example.com` в браузере, войдите и проверьте главную, входящие и календарь.

Caddy автоматически получает и продлевает сертификат Let's Encrypt для домена из `SYNODA_SITE_ADDRESS`; данные сертификатов лежат в volume `caddy_data`.

## 4. Конфигурация

Все параметры приложения — в `infra/.env` (см. шаблон [`infra/.env.example`](../../infra/.env.example)). После изменения:

```bash
cd /opt/synoda
sudo docker compose --env-file infra/.env -f infra/compose.yaml up -d --force-recreate api worker scheduler web
```

Ключевые группы:

- `SYNODA_SITE_ADDRESS`, `SYNODA_PUBLIC_BASE_URL`, `SYNODA_BIND_ADDRESS`, `SYNODA_HTTP_PORT`, `SYNODA_HTTPS_PORT` — адрес Caddy и публичные ссылки;
- `POSTGRES_*` — БД; порт 5432 не публикуется;
- `SYNODA_SECRET_KEY`, `SYNODA_ENCRYPTION_KEY` — секреты приложения; храните вне Git, делайте backup ключа отдельно от дампа БД;
- `SYNODA_AI_*` — см. [ai-setup.md](ai-setup.md);
- `SYNODA_TELEGRAM_BOT_TOKEN` — токен бота для исходящих уведомлений; chat id включается в интерфейсе;
- `SYNODA_SYNC_INTERVAL_MINUTES`, `SYNODA_RAW_RETENTION_DAYS`, `SYNODA_AUDIT_RETENTION_DAYS`;
- `SYNODA_CREATE_SWAP` (`auto` по умолчанию; `false` — не создавать swap) и `SYNODA_SWAP_SIZE_MB` (по умолчанию 2048) — host-side параметры `deploy.sh`, приложение их не использует;
- `BACKUP_*` — только host-скрипты бэкапа, не приложение.

> ⚠️ Не меняйте `SYNODA_ENCRYPTION_KEY` после подключения интеграций: зашифрованные учётные данные станут нечитаемыми. При компрометации ключа смените его и переподключите интеграции. `SYNODA_SECRET_KEY` также влияет на производный ключ шифрования, если `SYNODA_ENCRYPTION_KEY` пуст.

### Caddy и существующий reverse proxy

По умолчанию SYNODA занимает 80/443. Если они уже используются, задайте в `infra/.env`, например, `SYNODA_BIND_ADDRESS=127.0.0.1`, `SYNODA_HTTP_PORT=8080`, `SYNODA_HTTPS_PORT=8443` и проксируйте на них существующим Caddy/Nginx. Для TLS-сертификата внутреннего Caddy при этом используйте `SYNODA_SITE_ADDRESS=:80` не рекомендуется для production; лучше сохранить публичный домен и выдать сертификат существующим proxy, либо задать `:80` только для изолированного контура. `SYNODA_PUBLIC_BASE_URL` должен соответствовать реальному внешнему HTTPS-адресу.

## 5. AI-маршрут

SYNODA поставляется с выключенным ИИ: `SYNODA_AI_ENABLED=false`. Лента, поиск, задачи, правила и уведомления полностью работают. Для включения ассистента следуйте [ai-setup.md](ai-setup.md). Ключи провайдера хранятся только в `infra/.env`, не в БД и не в Git.

## 6. Обновление и откат

Перед обновлением всегда делайте внеплановый backup:

```bash
cd /opt/synoda
sudo ./infra/scripts/backup.sh
git fetch --tags
git log --oneline -5
git pull --ff-only
sudo ./infra/deploy.sh
```

`deploy.sh` пересоберёт образы, применит новые миграции и перезапустит сервисы. Для отката:

```bash
git checkout <предыдущий-тег-или-коммит>
sudo ./infra/deploy.sh
```

Схема БД может быть несовместима со старым кодом. Если релиз содержал несовместимую миграцию, остановите сервисы и восстановите дамп, снятый до обновления (`restore.sh`), либо примените `alembic downgrade <revision>` в контролируемой среде (в контейнере api) — автоматического downgrade deploy-скрипт не делает. После восстановления проверьте входящие, календарь и раздел «Согласования».

## 7. Резервное копирование

`infra/scripts/backup.sh`:

- выполняет `pg_dump -Fc --no-owner --no-privileges` внутри контейнера `db` (локальный сокет, пароль не покидает контейнер);
- проверяет архив через `pg_restore --list`;
- пишет в `infra/backups/synoda-<UTC>.dump` с правами `600`;
- опционально шифрует `age` (если задан `BACKUP_AGE_RECIPIENT`) и копирует через `rclone` (если задан `BACKUP_REMOTE`);
- удаляет архивы старше `BACKUP_RETENTION_DAYS` (по умолчанию 14).

Проверка и ручной запуск:

```bash
sudo ./infra/scripts/backup.sh
systemctl status synoda-backup.timer --no-pager
sudo systemctl list-timers synoda-backup.timer --no-pager
ls -lh infra/backups/
```

### Шифрование и внешняя копия

```bash
sudo apt-get install -y age rclone
age-keygen -o /root/synoda-backup-age.key   # публичный ключ age1... выведен в stderr/сохраните его
sudo chmod 600 /root/synoda-backup-age.key
```

В `infra/.env`:

```dotenv
BACKUP_AGE_RECIPIENT='age1...'
BACKUP_AGE_IDENTITY='/root/synoda-backup-age.key'   # нужен только restore.sh на этом хосте
BACKUP_REMOTE='remote:synoda-backups'
```

`rclone config` настройте отдельно. Ключ шифрования и identity храните **вне** сервера с дампами и вне Git. Без `BACKUP_REMOTE` копии остаются на том же диске — это не соответствует цели «внешняя резервная копия».

### Восстановление

> Восстановление **уничтожает текущие данные БД SYNODA**. Используйте отдельный стенд для проверки.

```bash
cd /opt/synoda
sudo ./infra/scripts/restore.sh infra/backups/synoda-20261220T033000Z.dump --yes
# для .age:
sudo ./infra/scripts/restore.sh infra/backups/synoda-20261220T033000Z.dump.age --yes
```

Скрипт останавливает `worker`, `scheduler`, `api`, запускает `db`, делает `pg_restore --clean --if-exists --exit-on-error --single-transaction`, переводит `executing`-действия в `unknown`, а `running` jobs — в `queued`, затем поднимает сервисы. Автоматической повторной отправки писем после restore нет. Проверьте:

- `/api/v1/health/ready`;
- вход владельцем, лента/задачи/календарь;
- раздел «Согласования»: все `unknown` требуют ручной сверки;
- интеграции: секреты восстановлены из дампа, но если менялся `SYNODA_ENCRYPTION_KEY`, потребуется повторная авторизация;
- `systemctl status synoda-backup.timer`.

Рекомендуемая проверка: минимум раз в квартал разворачивать чистый стенд, восстанавливать свежий дамп и проходить smoke-сценарий. Автоматизированный тест восстановления в CI не выполняется.

## 8. Логи, метрики, здоровье

```bash
docker compose --env-file infra/.env -f infra/compose.yaml logs -f api worker scheduler web
curl -fsS https://synoda.example.com/api/v1/health/live
curl -fsS https://synoda.example.com/api/v1/health/ready
```

`GET /api/v1/metrics` — Prometheus-текст, требует cookie владельца (не публикуйте анонимно). Можно проксировать через отдельный приватный scrape endpoint/VPN. В метриках: события по приоритету, очереди jobs/outbox, raw failures, статусы интеграций, открытые задачи, timestamp.

Логи структурированные (JSON) в stdout. Они не содержат тел событий, паролей и ключей. Docker logging ограничен 10 МБ × 3 файла на сервис.

## 9. Устранение неполадок

| Симптом | Что проверить |
|---|---|
| Caddy не получает сертификат | DNS A/AAAA указывает на сервер; 80/443 открыты в облаке и UFW; порты не заняты другим сервисом: `docker compose ... logs web` |
| `api` не healthy | `docker compose ... logs api`; чаще всего неверный `SYNODA_ENCRYPTION_KEY` (Fernet, base64) или `SYNODA_SECRET_KEY` короче 32 символов в production |
| Вход не удерживается | откройте сайт по HTTPS и домену из `SYNODA_SITE_ADDRESS`; cookie `Secure` не отправляется по HTTP/IP |
| Интеграция в `auth_required` | откройте «Интеграции» → «Обновить доступ», проверьте пароль приложения/права webhook/ICS-ссылку |
| Интеграция в `degraded` | смотрите `last_error_message`, `next_retry_at`; для 429/5xx повторится автоматически, для 4xx исправьте настройки и нажмите «Синхронизировать» |
| Ассистент отвечает `AI_NOT_CONFIGURED` | задайте `SYNODA_AI_*` и перезапустите контейнеры API; проверьте `GET /api/v1/settings/models` |
| `AI_PRIVACY_BLOCKED` | включите «Разрешить внешнюю модель» для workspace в Настройках либо настройте локальный маршрут |
| Порт 80/443 занят | остановите конфликтующий сервис или измените порты/проксирование (см. выше) |
| Бэкап не создаётся | `systemctl status synoda-backup.service`; запустите `sudo ./infra/scripts/backup.sh` вручную; проверьте права на `infra/backups` |

## 10. Чек-лист безопасности после установки

- [ ] SSH: только ключи, `PermitRootLogin prohibit-password`, желательно смена порта/allowlist через облачный firewall.
- [ ] Открыты только 22 (или ваш SSH), 80, 443; PostgreSQL/API не опубликованы на хосте.
- [ ] `infra/.env` имеет права 600 и владельца root; не коммитится (проверьте `git status`).
- [ ] Пароль владельца сменён в интерфейсе; bootstrap-пароль можно удалить из `.env` после первого входа (bootstrap при наличии пользователей его не использует).
- [ ] Настроены внешние зашифрованные бэкапы и проверено восстановление.
- [ ] Если включён ИИ: понятна политика внешнего провайдера, `allow_external_ai` включается только для разрешённых пространств.
- [ ] Если подключён Telegram: бот не публичный для чужих чатов, chat id указан только владельца.
- [ ] Настроен внешний мониторинг `/api/v1/health/ready` (снаружи нужен собственный uptime-check или разрешённый маршрут; `/health` не содержит чувствительных данных).
