// Общие функции авторизации через itch.io OAuth для Pages Functions.
//
// Поток: /api/itch/start -> itch.io/user/oauth -> /api/itch/callback.
// После обмена кода на токен сервер узнаёт ник и id игрока и подписывает
// HttpOnly-cookie efe_itch. Заявка на бету принимается только с этой cookie.
// Файл начинается с "_" — Cloudflare Pages не делает из него маршрут.

// itch.io OAuth работает по implicit-потоку: приложение получает только
// client_id, токен возвращается в #access_token на callback-страницу.
// Если в переменных Pages есть ITCH_CLIENT_SECRET — используем обычный
// authorization code flow (response_type=code + обмен кода на токен).
export const ITCH_AUTHORIZE_URL = "https://itch.io/user/oauth";
export const ITCH_API_BASE = "https://itch.io/api/1";
export const ITCH_TOKEN_URL = "https://itch.io/api/1/oauth/token";

// Публичный client_id приложения — не секрет. Нужен, чтобы вход не падал
// с 500, если переменная ITCH_CLIENT_ID не задана в Cloudflare Pages.
export const ITCH_CLIENT_ID_FALLBACK = "ea512a3ac6ecb42e85c3a500f5f5ddcb";

export function itchClientId(env) {
  return String(env?.ITCH_CLIENT_ID || ITCH_CLIENT_ID_FALLBACK).trim();
}

export function itchClientSecret(env) {
  return String(env?.ITCH_CLIENT_SECRET || "").trim();
}

export const SESSION_COOKIE = "efe_itch";
export const SESSION_TTL = 24 * 60 * 60;

// Headers-объект с поддержкой нескольких Set-Cookie (массив значений).
export function buildHeaders(base, extra) {
  const h = new Headers(base);
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      h.delete(k);
      if (Array.isArray(v)) {
        for (const item of v) h.append(k, String(item));
      } else {
        h.set(k, String(v));
      }
    }
  }
  return h;
}

export function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: buildHeaders(
      { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      headers
    ),
  });
}

export function redirect(location, headers) {
  return new Response(null, {
    status: 302,
    headers: buildHeaders({ Location: location, "Cache-Control": "no-store" }, headers),
  });
}

export function parseCookies(request) {
  const raw = request.headers.get("cookie") || "";
  const out = {};
  raw.split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k) return;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  });
  return out;
}

export function isSecure(request) {
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function sessionCookie(value, request, maxAge) {
  const bits = [
    SESSION_COOKIE + "=" + value,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=" + (maxAge == null ? SESSION_TTL : maxAge),
  ];
  if (isSecure(request)) bits.push("Secure");
  return bits.join("; ");
}

export function clearSessionCookie(request) {
  return sessionCookie("", request, 0);
}

export function siteOrigin(request, env) {
  const configured = String(env?.SITE_URL || "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  return new URL(request.url).origin;
}

export function redirectUri(request, env) {
  const configured = String(env?.ITCH_REDIRECT_URI || "").trim();
  if (configured) return configured;
  return siteOrigin(request, env) + "/api/itch/callback";
}

function sessionSecret(env) {
  return String(env?.ITCH_COOKIE_SECRET || env?.TURNSTILE_SECRET || "");
}

function b64url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlFromString(str) {
  return b64url(new TextEncoder().encode(str));
}

function bytesFromB64url(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const base = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(base);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

export async function signSession(user, secret) {
  const payload = {
    uid: Number(user.id),
    username: String(user.username),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL,
  };
  const encoded = b64urlFromString(JSON.stringify(payload));
  const sig = b64url(await hmac(secret, encoded));
  return encoded + "." + sig;
}

export async function getItchSession(request, env) {
  const secret = sessionSecret(env);
  if (!secret) return null;
  const cookies = parseCookies(request);
  const raw = cookies[SESSION_COOKIE];
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;

  const encoded = raw.slice(0, dot);
  const sigText = raw.slice(dot + 1);
  try {
    const expected = b64url(await hmac(secret, encoded));
    if (expected.length !== sigText.length) return null;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
      diff |= expected.charCodeAt(i) ^ sigText.charCodeAt(i);
    }
    if (diff !== 0) return null;

    const payload = JSON.parse(new TextDecoder().decode(bytesFromB64url(encoded)));
    if (!payload || typeof payload !== "object") return null;
    if (!Number.isFinite(payload.uid) || !payload.username) return null;
    if (!Number.isFinite(payload.exp) || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return { id: Number(payload.uid), username: String(payload.username) };
  } catch {
    return null;
  }
}

export function sessionSecretAvailable(env) {
  return Boolean(sessionSecret(env));
}

export async function fetchItchProfile(token) {
  const attempts = [
    { url: ITCH_API_BASE + "/oauth/me", headers: { Authorization: "Bearer " + token } },
    { url: ITCH_API_BASE + "/me", headers: { Authorization: "Bearer " + token } },
    { url: ITCH_API_BASE + "/" + encodeURIComponent(token) + "/me", headers: {} },
  ];
  for (const a of attempts) {
    try {
      const r = await fetch(a.url, {
        headers: { Accept: "application/json", ...a.headers },
      });
      if (!r.ok) continue;
      const data = await r.json();
      const user = data && (data.user || (data.username ? data : null));
      if (user && user.id != null && user.username) {
        return { id: Number(user.id), username: String(user.username) };
      }
    } catch {
      // пробуем следующий вариант
    }
  }
  return null;
}

// Подписанное состояние для OAuth-входа из приложений (PC/Android):
// внутри redirect приложения и одноразовый state, снаружи HMAC-подпись.
export async function signAppState(obj, secret) {
  const payload = { ...obj, exp: Math.floor(Date.now() / 1000) + 600 };
  const encoded = b64urlFromString(JSON.stringify(payload));
  const sig = b64url(await hmac(secret, encoded));
  return encoded + "." + sig;
}

export async function verifyAppState(token, secret) {
  if (!token || !secret) return null;
  const dot = String(token).lastIndexOf(".");
  if (dot <= 0) return null;
  const encoded = String(token).slice(0, dot);
  const sigText = String(token).slice(dot + 1);
  try {
    const expected = b64url(await hmac(secret, encoded));
    if (expected.length !== sigText.length) return null;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sigText.charCodeAt(i);
    if (diff !== 0) return null;
    const payload = JSON.parse(new TextDecoder().decode(bytesFromB64url(encoded)));
    if (!payload || typeof payload !== "object") return null;
    if (!Number.isFinite(payload.exp) || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// Обмен authorization code на access_token (если задан ITCH_CLIENT_SECRET).
export async function exchangeItchCode(code, request, env) {
  const secret = itchClientSecret(env);
  if (!secret) return null;
  const form = new URLSearchParams();
  form.set("client_id", itchClientId(env));
  form.set("client_secret", secret);
  form.set("grant_type", "authorization_code");
  form.set("code", code);
  form.set("redirect_uri", redirectUri(request, env));
  try {
    const r = await fetch(ITCH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
    });
    if (!r.ok) return null;
    const data = await r.json();
    const token = data && (data.access_token || data.token);
    if (!token) return null;
    let user = data.user && data.user.username
      ? { id: Number(data.user.id), username: String(data.user.username) }
      : null;
    if (!user) user = await fetchItchProfile(token);
    if (!user) return null;
    return { token, user };
  } catch {
    return null;
  }
}
