// Выдача пропуска после проверки Cloudflare Turnstile.
//
// Страница gate.html присылает сюда токен виджета. Функция проверяет его
// секретом TURNSTILE_SECRET (живёт в переменных Cloudflare, в браузер не
// попадает), подписывает пропуск и ставит его в HttpOnly-cookie. Читать
// cookie из JS нельзя — и не нужно: её проверяет _middleware.js.

const COOKIE = "efe_gate";
const PASS_TTL = 60 * 60;

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function hex(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

async function sign(exp, ray, env) {
  const secret = env.GATE_KEY || env.TURNSTILE_SECRET || "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("efe-gate|" + secret));
  const key = await crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const data = new TextEncoder().encode("v1|" + exp + "|" + ray);
  return hex(await crypto.subtle.sign("HMAC", key, data));
}

function newRay() {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return hex(b);
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let token = "";
  let ray = "";
  try {
    const body = await request.json();
    token = String(body?.token ?? "").trim();
    const given = String(body?.id ?? "").trim().toLowerCase();
    ray = /^[0-9a-f]{6,16}$/.test(given) ? given : "";
  } catch {
    ray = newRay();
    console.log("[gate] " + ray + " body: не JSON");
    return json({ ok: false, error: "body", ray }, 400);
  }
  if (!ray) ray = newRay();

  if (!env.TURNSTILE_SECRET) {
    console.log("[gate] " + ray + " config: нет TURNSTILE_SECRET");
    return json({ ok: false, error: "config", ray }, 503);
  }

  if (token.length < 10 || token.length > 2048) {
    console.log("[gate] " + ray + " token: длина " + token.length);
    return json({ ok: false, error: "token", ray }, 400);
  }

  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET);
  form.set("response", token);
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) form.set("remoteip", ip);

  let verdict = {};
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
    });
    verdict = await r.json();
  } catch (e) {
    console.log("[gate] " + ray + " cloudflare: " + (e && e.message ? e.message : "сеть"));
    return json({ ok: false, error: "cloudflare", ray }, 502);
  }

  if (!verdict.success) {
    const list = verdict["error-codes"] || [];
    const why = list.join(",") || "?";
    // Ошибка настройки — наша вина: клиент в этом случае пускает.
    if (list.includes("invalid-hostname") || list.includes("invalid-input-secret")) {
      console.log("[gate] " + ray + " config: " + why);
      return json({ ok: false, error: "config", ray }, 503);
    }
    console.log("[gate] " + ray + " captcha: " + why);
    return json({ ok: false, error: "captcha", ray }, 403);
  }

  const exp = Math.floor(Date.now() / 1000) + PASS_TTL;
  const sig = await sign(exp, ray, env);
  console.log("[gate] " + ray + " ok");

  return new Response(JSON.stringify({ ok: true, exp, ray }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      // Без HttpOnly: клиентский сторож (gate.js) должен видеть пропуск,
      // иначе он будет гонять человека по кругу. Подделать пропуск нельзя
      // все равно — сервер сверяет подпись.
      "Set-Cookie":
        COOKIE + "=" + encodeURIComponent(exp + "." + ray + "." + sig) +
        "; Path=/; Max-Age=" + PASS_TTL + "; Secure; SameSite=Lax",
    },
  });
}