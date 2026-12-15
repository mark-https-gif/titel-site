// Заявка на бесплатную бету Escape From Eric (Cloudflare Pages Function).
//
// Страница beta.html присылает причину, контакт и токен Turnstile. Аккаунт
// itch.io берётся из подписанной cookie, которую ставит /api/itch/callback,
// — вручную ввести чужой ник нельзя. Функция проверяет капчу, валидирует
// поля и пишет заявку в Supabase (таблица beta_applications). Оплаты нет:
// итог 0 ₽, карточные данные никуда не передаются и не хранятся.

import { getItchSession } from "./_itch.js";

const SUPABASE_URL = "https://fgzngrvhahgigwnygerq.supabase.co";
const SUPABASE_KEY = "sb_publishable_YYOatwvrCGIMRC8SMG9DYw_x9f5FZWj";

const RATE_WINDOW = 10 * 60 * 1000;
const RATE_MAX = 5;
const hits = new Map();

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function rateLimited(ip) {
  if (!ip) return false;
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW);
  if (list.length >= RATE_MAX) {
    hits.set(ip, list);
    return true;
  }
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      if (!v.length || now - v[v.length - 1] > RATE_WINDOW) hits.delete(k);
    }
  }
  return false;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let body = {};
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "body" }, 400);
  }

  // Ловушка для ботов: поле скрыто от людей. Отвечаем как обычно, но
  // ничего не пишем, чтобы спамер не понял, что его отсекли.
  if (String(body?.website ?? "").trim()) return json({ ok: true }, 201);

  const ip = request.headers.get("cf-connecting-ip") || "";
  if (rateLimited(ip)) return json({ ok: false, error: "rate" }, 429);

  const session = await getItchSession(request, env);
  if (!session || !/^[A-Za-z0-9_-]{1,64}$/.test(session.username)) {
    return json({ ok: false, error: "auth" }, 401);
  }
  const itch = session.username;
  const reason = String(body?.reason ?? "").trim();
  const contact = String(body?.contact ?? "").trim();
  const device = String(body?.device_os ?? "").trim();

  if (!["windows", "linux", "android"].includes(device)) {
    return json({ ok: false, error: "device" }, 400);
  }
  if (reason.length < 30 || reason.length > 1500) return json({ ok: false, error: "reason" }, 400);
  if (contact.length > 200) return json({ ok: false, error: "contact" }, 400);

  const token = String(body?.token ?? "").trim();
  const recaptchaToken = String(body?.recaptcha_token ?? "").trim();
  if (!token && !recaptchaToken) return json({ ok: false, error: "captcha" }, 400);

  // Основная проверка — Cloudflare Turnstile, резервная — Google reCAPTCHA v2.
  // Достаточно пройти любую из них.
  let captchaPassed = false;
  let hasCaptchaConfig = false;

  if (token) {
    const secret = env.TURNSTILE_SECRET || "";
    if (!secret) {
      console.log("[beta] config: нет TURNSTILE_SECRET");
    } else {
      hasCaptchaConfig = true;
      try {
        const form = new FormData();
        form.set("secret", secret);
        form.set("response", token);
        if (ip) form.set("remoteip", ip);
        const vr = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          body: form,
        });
        const v = await vr.json();
        if (v && v.success) captchaPassed = true;
      } catch (e) {
        console.log("[beta] turnstile: " + (e && e.message));
      }
    }
  }

  if (!captchaPassed && recaptchaToken) {
    const secret = env.RECAPTCHA_SECRET || "";
    if (!secret) {
      console.log("[beta] config: нет RECAPTCHA_SECRET");
    } else {
      hasCaptchaConfig = true;
      try {
        const form = new FormData();
        form.set("secret", secret);
        form.set("response", recaptchaToken);
        if (ip) form.set("remoteip", ip);
        const vr = await fetch("https://www.google.com/recaptcha/api/siteverify", {
          method: "POST",
          body: form,
        });
        const v = await vr.json();
        if (v && v.success) captchaPassed = true;
      } catch (e) {
        console.log("[beta] recaptcha: " + (e && e.message));
      }
    }
  }

  if (!captchaPassed) {
    if (!hasCaptchaConfig) return json({ ok: false, error: "config" }, 500);
    return json({ ok: false, error: "captcha" }, 403);
  }

  const url = (env.SUPABASE_URL || SUPABASE_URL).replace(/\/+$/, "") + "/rest/v1/beta_applications";
  const key = env.SUPABASE_ANON_KEY || env.SUPABASE_KEY || SUPABASE_KEY;

  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        itch,
        itch_user_id: session.id,
        contact: contact || null,
        reason,
        device_os: device,
        source: "site",
      }),
    });

    if (r.status === 409) return json({ ok: false, error: "duplicate" }, 409);

    if (!r.ok) {
      const text = await r.text();
      if (text.includes("23505") || text.toLowerCase().includes("duplicate"))
        return json({ ok: false, error: "duplicate" }, 409);
      console.log("[beta] supabase " + r.status + ": " + text.slice(0, 300));
      return json({ ok: false, error: "save" }, 502);
    }
  } catch (e) {
    console.log("[beta] supabase: " + (e && e.message));
    return json({ ok: false, error: "save" }, 502);
  }

  return json({ ok: true }, 201);
}
