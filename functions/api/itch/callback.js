// Callback itch.io OAuth.
//
// GET возвращает маленькую HTML-страницу. При implicit-потоке itch.io кладёт
// access_token в #access_token (фрагмент не уходит на сервер) — страница сама
// читает его из location.hash. При code flow токен приходит в ?code=...
// Страница отправляет POST сюда же, сервер проверяет токен/код через API
// itch.io, узнаёт профиль и ставит подписанную cookie.
import {
  exchangeItchCode,
  fetchItchProfile,
  json,
  sessionCookie,
  sessionSecretAvailable,
  signSession,
  verifyAppState,
} from "../_itch.js";

const SUPABASE_URL = "https://fgzngrvhahgigwnygerq.supabase.co";
const SUPABASE_KEY = "sb_publishable_YYOatwvrCGIMRC8SMG9DYw_x9f5FZWj";

function appUrl(base, params) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  return u.toString();
}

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

  var query = new URLSearchParams(window.location.search || '');
  var hash = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  var code = query.get('code') || '';
  var token = hash.get('access_token') || '';
  // itch в implicit-потоке возвращает параметры во фрагменте (#access_token=...&state=...),
  // в code-потоке — в query. Берём state из обоих мест.
  var state = query.get('state') || hash.get('state') || '';
  var err = query.get('error') || hash.get('error') || '';
  if (err) { done('denied'); return; }
  if (!code && !token) { done('denied'); return; }

  // Токен больше не нужен в адресной строке.
  try { window.history.replaceState({}, '', window.location.pathname); } catch (e) {}

  fetch('/api/itch/callback', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(code ? { code: code, state: state } : { access_token: token, state: state })
  }).then(function (r) {
    return r.json().then(function (d) { return { status: r.status, data: d }; });
  }).then(function (res) {
    if (res.data && res.data.redirect) {
      window.location.replace(res.data.redirect);
      return;
    }
    if (res.status === 200 && res.data && res.data.ok) {
      done('ok');
    } else {
      done(res.data && res.data.error === 'config' ? 'config' : 'profile');
    }
  }).catch(function () {
    text('Не удалось связаться с сервером.');
    NOTE.textContent = '';
    var a = document.createElement('a');
    a.href = '/beta.html';
    a.textContent = 'Вернуться на страницу заявки';
    NOTE.appendChild(a);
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

export async function onRequestGet({ request, env }) {
  // Если в query пришла ошибка (например, пользователь отказал) — сразу назад.
  const url = new URL(request.url);
  if (url.searchParams.get("error")) {
    const stateToken = url.searchParams.get("state") || "";
    const secret = env.ITCH_COOKIE_SECRET || env.TURNSTILE_SECRET || "";
    const st = stateToken ? await verifyAppState(stateToken, secret) : null;
    const location = st
      ? appUrl(st.r, { error: "denied", state: st.s })
      : "/beta.html?itch=denied";
    return new Response(null, {
      status: 302,
      headers: { Location: location, "Cache-Control": "no-store" },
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

  const stateToken = String(body?.state ?? "").trim();
  const secret = env.ITCH_COOKIE_SECRET || env.TURNSTILE_SECRET || "";
  if (!sessionSecretAvailable(env)) {
    console.log("[itch] config: нет ITCH_COOKIE_SECRET / TURNSTILE_SECRET");
    return json({ ok: false, error: "config" }, 500);
  }
  const appState = stateToken ? await verifyAppState(stateToken, secret) : null;
  if (stateToken && !appState) return json({ ok: false, error: "state" }, 400);

  function appFail(error, status) {
    if (appState) {
      return json(
        { ok: false, error, redirect: appUrl(appState.r, { error, state: appState.s }) },
        200
      );
    }
    return json({ ok: false, error }, status);
  }

  const code = String(body?.code ?? "").trim();
  const tokenInput = String(body?.access_token ?? "").trim();

  if (!code && (!tokenInput || tokenInput.length < 10 || tokenInput.length > 200)) {
    return appFail("token", 400);
  }
  if (code && (code.length < 5 || code.length > 500)) {
    return appFail("token", 400);
  }

  let token = tokenInput;
  let user = null;
  if (code) {
    const exchanged = await exchangeItchCode(code, request, env);
    if (!exchanged) {
      console.log("[itch] не удалось обменять code (проверьте ITCH_CLIENT_SECRET)");
      return appFail("profile", 401);
    }
    token = exchanged.token;
    user = exchanged.user;
  } else {
    user = await fetchItchProfile(token);
  }
  if (!user) return appFail("profile", 401);

  const signed = await signSession(user, secret);
  const headers = { "Set-Cookie": sessionCookie(signed, request) };

  // Вход из приложения EFE Login: меняем itch-токен на одноразовый код
  // через Supabase Edge Function, затем возвращаем приложение по redirect.
  if (appState) {
    try {
      const er = await fetch(SUPABASE_URL + "/functions/v1/efe-itch-auth", {
        method: "POST",
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: "Bearer " + SUPABASE_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "oauth_issue", access_token: token }),
      });
      const ed = await er.json().catch(() => ({}));
      if (!er.ok || !ed || !ed.ok) {
        const err = ed?.error === "not_approved" ? "not_approved" : "server";
        return json(
          { ok: false, error: err, redirect: appUrl(appState.r, { error: err, state: appState.s }) },
          200
        );
      }
      return json(
        {
          ok: true,
          user: { id: user.id, username: user.username },
          redirect: appUrl(appState.r, { code: ed.code, state: appState.s }),
        },
        200,
        headers
      );
    } catch (e) {
      console.log("[itch] oauth_issue: " + (e && e.message));
      return json(
        {
          ok: false,
          error: "server",
          redirect: appUrl(appState.r, { error: "server", state: appState.s }),
        },
        200
      );
    }
  }

  return json({ ok: true, user: { id: user.id, username: user.username } }, 200, headers);
}
