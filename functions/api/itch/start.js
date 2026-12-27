// Начало входа через itch.io: уводит на страницу авторизации itch.io.
// Если передан app=1&redirect=...&state=... — это вход из EFE Login (PC/Android):
// redirect и state подписываются и вернутся в callback, а затем приложение
// получит одноразовый код для обмена на игровой токен.
import {
  ITCH_AUTHORIZE_URL,
  itchClientId,
  itchClientSecret,
  json,
  redirect,
  redirectUri,
  signAppState,
} from "../_itch.js";

function appRedirectAllowed(value) {
  const v = String(value || "").trim();
  if (v === "efelogin://auth") return true;
  return /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}\/callback$/.test(v);
}

export async function onRequestGet({ request, env }) {
  const reqUrl = new URL(request.url);
  const url = new URL(ITCH_AUTHORIZE_URL);
  url.searchParams.set("client_id", itchClientId(env));
  url.searchParams.set("scope", "profile:me");
  url.searchParams.set("response_type", itchClientSecret(env) ? "code" : "token");
  url.searchParams.set("redirect_uri", redirectUri(request, env));

  const isApp = reqUrl.searchParams.get("app") === "1";
  if (isApp) {
    const redirectTo = String(reqUrl.searchParams.get("redirect") || "").trim();
    const nonce = String(reqUrl.searchParams.get("state") || "").trim();
    const secret = env.ITCH_COOKIE_SECRET || env.TURNSTILE_SECRET || "";
    if (!secret) return json({ ok: false, error: "config" }, 500);
    if (!appRedirectAllowed(redirectTo))
      return json({ ok: false, error: "redirect" }, 400);
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(nonce))
      return json({ ok: false, error: "state" }, 400);
    const signed = await signAppState({ r: redirectTo, s: nonce }, secret);
    url.searchParams.set("state", signed);
  }

  return redirect(url.toString());
}
