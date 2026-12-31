// Новогодняя акция Escape From Eric: первые 50 человек получают бесплатный
// доступ к бете автоматически, без заявок. Акция идёт до 3 января 2027
// включительно (до 4 января 00:00 МСК).
//
// GET  /api/beta — статус акции: { ok, active, left, taken, total, ends_at }
// POST /api/beta — получить место: нужен вход через itch.io (cookie efe_itch)
//                   + проверка «я не робот» (Turnstile или reCAPTCHA v2).
// Выдача атомарная на стороне Supabase: RPC beta_promo_claim (ровно 50 мест,
// одно место на itch.io-аккаунт, окно акции проверяется на сервере).

import { getItchSession } from "./_itch.js";

const SUPABASE_URL = "https://fgzngrvhahgigwnygerq.supabase.co";
const SUPABASE_KEY = "sb_publishable_YYOatwvrCGIMRC8SMG9DYw_x9f5FZWj";

const RATE_WINDOW = 10 * 60 * 1000;
const RATE_MAX = 8;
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

function supabaseCfg(env) {
  const url = (env.SUPABASE_URL || SUPABASE_URL).replace(/\/+$/, "");
  const key = env.SUPABASE_ANON_KEY || env.SUPABASE_KEY || SUPABASE_KEY;
  return { url, key };
}

async function rpc(env, fn, params) {
  const { url, key } = supabaseCfg(env);
  const r = await fetch(url + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(params || {}),
  });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) {}
  return { status: r.status, ok: r.ok, data, text };
}

export async function onRequestGet(context) {
  const { env } = context;
  try {
    const r = await rpc(env, "beta_promo_status", {});
    if (!r.ok || !r.data) {
      console.log("[beta] status error " + r.status + ": " + String(r.text || "").slice(0, 200));
      return json({ ok: false, error: "config" }, 502);
    }
    return json(
      {
        ok: true,
        active: !!r.data.active,
        started: !!r.data.started,
        left: Number(r.data.left) || 0,
        taken: Number(r.data.taken) || 0,
        total: Number(r.data.total) || 50,
        ends_at: r.data.ends_at || "2027-01-04T00:00:00+03:00",
      },
      200
    );
  } catch (e) {
    console.log("[beta] status: " + (e && e.message));
    return json({ ok: false, error: "network" }, 502);
  }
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
  // ничего не выдаём.
  if (String(body?.website ?? "").trim()) return json({ ok: true }, 201);

  const ip = request.headers.get("cf-connecting-ip") || "";
  if (rateLimited(ip)) return json({ ok: false, error: "rate" }, 429);

  const session = await getItchSession(request, env);
  if (!session || !/^[A-Za-z0-9_-]{1,64}$/.test(session.username)) {
    return json({ ok: false, error: "auth" }, 401);
  }
  const itch = session.username;

  const contact = String(body?.contact ?? "").trim();
  const device = String(body?.device_os ?? "").trim();
  if (contact.length > 200) return json({ ok: false, error: "contact" }, 400);
  if (device && !["windows", "linux", "android"].includes(device)) {
    return json({ ok: false, error: "device" }, 400);
  }

  const token = String(body?.token ?? "").trim();
  const recaptchaToken = String(body?.recaptcha_token ?? "").trim();

  // Проверка «я не робот»: Cloudflare Turnstile (основная), при сбое —
  // Google reCAPTCHA v2. Нужна, чтобы боты не разобрали 50 мест.
  let captchaPassed = false;
  let hasCaptchaConfig = false;
  const yes = (v) => v === true || v === "true" || v === 1 || v === "1";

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
        if (v && yes(v.success)) captchaPassed = true;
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
        if (v && yes(v.success)) captchaPassed = true;
      } catch (e) {
        console.log("[beta] recaptcha: " + (e && e.message));
      }
    }
  }

  if (!captchaPassed) {
    if (!hasCaptchaConfig) return json({ ok: false, error: "config" }, 500);
    return json({ ok: false, error: "captcha" }, 403);
  }

  try {
    const r = await rpc(env, "beta_promo_claim", {
      p_itch: itch,
      p_itch_user_id: session.id || null,
      p_contact: contact || null,
      p_device: device || null,
    });
    const d = r.data || {};
    if (r.ok && d.ok) {
      return json(
        {
          ok: true,
          slot: Number(d.slot) || 0,
          left: Number(d.left) || 0,
          total: Number(d.total) || 50,
          already: !!d.already,
        },
        200
      );
    }
    if (r.ok && !d.ok) {
      const err = String(d.error || "save");
      if (err === "sold_out") return json({ ok: false, error: "sold_out" }, 409);
      if (err === "ended") return json({ ok: false, error: "ended" }, 410);
      if (err === "not_started") return json({ ok: false, error: "not_started" }, 410);
      if (err === "auth") return json({ ok: false, error: "auth" }, 401);
      return json({ ok: false, error: "save" }, 502);
    }
    console.log("[beta] rpc " + r.status + ": " + String(r.text || "").slice(0, 300));
    return json({ ok: false, error: "save" }, 502);
  } catch (e) {
    console.log("[beta] rpc: " + (e && e.message));
    return json({ ok: false, error: "network" }, 502);
  }
}
