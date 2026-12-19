# Escape From Eric — сайт игры

Отдельный переработанный сайт игры Escape From Eric (студия TITEL).
Сайт студии — отдельный проект: `https://titel-company.pages.dev/`.

## Что нового

- `index.html` — новый лендинг игры (VHS-эстетика: графит + красный): герой,
  «Об игре», галерея кадров с лайтбоксом, «Скачать демо 2.0» (Windows / Android /
  Linux / EFE Launcher с SHA-256), системные требования, EFE SDK, аркада «Змейка
  Эрика», FAQ, поддержка, подвал.
- `game.css`, `game.js` — стили и логика нового лендинга.
- Остальные страницы и функции перенесены без изменений из прежнего `TitelSite`:
  `account.html`, `admin.html`, `beta.html`, `call.html`, `checker.html`,
  `docs.html`, `gate.html`, `license.html`, `linux.html`, `login.html`,
  `mods.html`, `news.html`, `privacy.html`, `rules.html`, `account.css`,
  `account-common.js`, `gate.js`, `session.js`, `voice-call.js`, `audio/`,
  `downloads/`, `files/`, `img/`, `functions/`, `supabase/`.

## Ссылка на сайт студии

В подвале `index.html` ссылка помечена `data-company="..."`, базовый адрес в
`game.js`:

```js
var CONFIG = { companySite: 'https://titel-company.pages.dev/' };
```

Локально ссылка ведёт на `../TitelCompanySite/`.

## Cloudflare Pages Functions и переменные окружения

Проект остаётся прежним — `titel-site` (`https://titel-site.pages.dev`), чтобы не
ломать ссылки из лаунчера, Supabase Auth и виджет Turnstile.

В `functions/` используются переменные окружения Pages (заданы в настройках
проекта `titel-site`, в репозиторий не кладутся):

| Переменная | Где используется |
|---|---|
| `TURNSTILE_SECRET` | `functions/api/gate.js`, `functions/api/beta.js`, `_itch.js` |
| `GATE_KEY` | подпись cookie шлюза (если не задан — берётся `TURNSTILE_SECRET`) |
| `TURNSTILE_HOSTNAMES` | список разрешённых хостов для Turnstile |
| `ITCH_CLIENT_ID` / `ITCH_CLIENT_SECRET` | OAuth itch.io (client_id есть публичный fallback) |
| `ITCH_COOKIE_SECRET` | подпись cookie `efe_itch` |
| `SITE_URL` / `ITCH_REDIRECT_URI` | адрес возврата OAuth (по умолчанию origin запроса) |
| `GATE_OFF` | аварийное отключение серверного шлюза |

Сам шлюз сейчас выключен: `GATE_ENABLED = false` в `functions/_middleware.js` и
`ENABLED = false` в `gate.js`.

## Локальный просмотр

```powershell
python -m http.server 8081 --directory C:\Projects\EfeGameSite
```

Открыть `http://localhost:8081/`. Страницы без бэкенда работают как статика;
`functions/api/*` локально требуют `wrangler pages dev`.

## Деплой (Cloudflare Pages)

```powershell
cd C:\Projects\EfeGameSite
powershell -ExecutionPolicy Bypass -File .\deploy.ps1
```

или вручную:

```powershell
cmd /c "npx --yes wrangler pages deploy . --project-name=titel-site --branch=main"
```

Первый запуск потребует авторизации (`cmd /c "npx wrangler login"`) или
переменных `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`.

Альтернатива — Git-интеграция: если репозиторий GitHub подключён к проекту
`titel-site`, достаточно запушить изменения в ветку `main`.

Перед публикацией убедиться, что в Cloudflare Pages у проекта `titel-site`
заданы переменные окружения из таблицы выше, а в Turnstile и Supabase Auth
указан домен `titel-site.pages.dev` (если он ещё где-то не прописан).
