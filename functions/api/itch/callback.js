// Callback itch.io OAuth (implicit flow).
//
// GET возвращает маленькую HTML-страницу: itch.io кладёт access_token в
// #access_token (фрагмент не уходит на сервер), поэтому страница сама
// читает его из location.hash и отправляет POST сюда же. POST проверяет
// токен через API itch.io, узнаёт профиль и ставит подписанную cookie.
import {
  fetchItchProfile,
  json,
  sessionCookie,
  sessionSecretAvailable,
  signSession,
  siteOrigin,
} from "../_itch.js";

function callbackPage() {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Вход через itch.io — Escape From Eric</title>
<style>
  html, body { margin: 0; height: 100%; background: #06060a; color: #e7e7ee;
    font-family: "Segoe UI", Roboto, Arial, sans-serif; }
  .box { min-height: 100%; display: flex; align-items: center; justify-content: center;
    text-align: center; padding: 24px; box-sizing: border-box; }
  .box b { display: block; font-size: 18px; margin-bottom: 8px; }
  .box span { color: #8b8b98; font-size: 14px; }
  a { color: #e7e7ee; }
</style>
</head>
<body>
<div class="box">
  <div>
    <b id="title">Подтверждаем вход…</b>
    <span id="note">Не закрывайте страницу.</span>
  </div>
</div>
<script>
(function () {
  var TITLE = document.getElementById('title');
  var NOTE = document.getElementById('note');
  function done(param) {
    window.location.replace('/beta.html?itch=' + encodeURIComponent(param));
  }
  function text(s) {
    TITLE.textContent = s;
    NOTE.textContent = 'Сейчас вернём на страницу заявки.';
  }

  var params = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  var token = params.get('access_token') || '';
  var err = params.get('error') || '';
  if (err) { done('denied'); return; }
  if (!token) { done('denied'); return; }

  // Токен больше не нужен в адресной строке.
  try { window.history.replaceState({}, '', window.location.pathname); } catch (e) {}

  fetch('/api/itch/callback', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: token })
  }).then(function (r) {
    return r.json().then(function (d) { return { status: r.status, data: d }; });
  }).then(function (res) {
    if (res.status === 200 && res.data && res.data.ok) {
      done('ok');
    } else {
      done('profile');
    }
  }).catch(function () {
    text('Не удалось связаться с сервером.');
    NOTE.innerHTML = '<a href="/beta.html">Вернуться на страницу заявки</a>';
  });
})();
</script>
</body>
</html>`;
}

const HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
};

export async function onRequestGet({ request }) {
  // Если в query пришла ошибка (например, пользователь отказал) — сразу назад.
  const url = new URL(request.url);
  if (url.searchParams.get("error")) {
    return new Response(null, {
      status: 302,
      headers: { Location: "/beta.html?itch=denied", "Cache-Control": "no-store" },
    });
  }
  return new Response(callbackPage(), { status: 200, headers: new Headers(HTML_HEADERS) });
}

export async function onRequestPost({ request, env }) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "body" }, 400);
  }

  const token = String(body?.access_token ?? "").trim();
  if (!token || token.length < 10 || token.length > 200) {
    return json({ ok: false, error: "token" }, 400);
  }

  if (!sessionSecretAvailable(env)) {
    console.log("[itch] config: нет ITCH_COOKIE_SECRET / TURNSTILE_SECRET");
    return json({ ok: false, error: "config" }, 500);
  }

  const user = await fetchItchProfile(token);
  if (!user) return json({ ok: false, error: "profile" }, 401);

  const secret = env.ITCH_COOKIE_SECRET || env.TURNSTILE_SECRET || "";
  const signed = await signSession(user, secret);

  return json({ ok: true, user: { id: user.id, username: user.username } }, 200, {
    "Set-Cookie": sessionCookie(signed, request),
  });
}
