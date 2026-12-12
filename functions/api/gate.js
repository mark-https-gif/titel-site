// Выдача и проверка пропуска после Cloudflare Turnstile (Cloudflare Pages).
//
// Страница gate.html присылает сюда токен виджета. Функция проверяет его
// секретом TURNSTILE_SECRET (живёт в переменных Cloudflare, в браузер не
// попадает), подписывает пропуск и ставит его в cookie. Читать cookie из
// JS можно — но не нужно: подпись проверяет _middleware.js, а страницы
// дополнительно спрашивают action "verify" (см. ниже) — так подделанная
// из консоли cookie не даёт ничего.
//
// Формат пропуска и ключ подписи совпадают с _middleware.js, иначе сервер
// и страница не поймут друг друга.

const COOKIE = "efe_gate";
const PASS_TTL = 60 * 60;

// Проверка готового пропуска дешевле выдачи (без похода в Cloudflare),
// поэтому лимит выше: человек открывает 60 страниц в час.
const VERIFY_MAX = 120;
const RATE_WINDOW = 10 * 60 * 1000;
const verifies = new Map();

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

async function keyFor(env, usage) {
  const secret = env.GATE_KEY || env.TURNSTILE_SECRET || "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("efe-gate|" + secret));
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function sign(exp, ray, env) {
  const key = await keyFor(env, "sign");
  const data = new TextEncoder().encode("v1|" + exp + "|" + ray);
  return hex(await crypto.subtle.sign("HMAC", key, data));
}

async function verifyPass(exp, ray, sig, env) {
  try {
    const key = await keyFor(env, "verify");
    const data = new TextEncoder().encode("v1|" + exp + "|" + ray);
    return await crypto.subtle.verify(
      "HMAC",
      key,
      Uint8Array.from(sig.match(/../g).map((h) => parseInt(h, 16))),
      data,
    );
  } catch {
    return false;
  }
}

function newRay() {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return hex(b);
}

function rateLimited(ip) {
  const now = Date.now();
  const list = (verifies.get(ip) || []).filter((t) => now - t < RATE_WINDOW);
  if (list.length >= VERIFY_MAX) {
    verifies.set(ip, list);
    return true;
  }
  list.push(now);
  verifies.set(ip, list);
  if (verifies.size > 5000) {
    for (const [k, v] of verifies) {
      if (!v.length || now - v[v.length - 1] > RATE_WINDOW) verifies.delete(k);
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
    const ray0 = newRay();
    console.log("[gate] " + ray0 + " body: не JSON");
    return json({ ok: false, error: "body", ray: ray0 }, 400);
  }

  // ---- проверка готового пропуска -------------------------------------
  const check = String(body?.verify ?? "").trim();
  if (check) {
    const ip = request.headers.get("cf-connecting-ip") || "";
    if (ip && rateLimited(ip)) return json({ ok: false, error: "rate" }, 429);

    const parts = check.split(".");
    if (parts.length !== 3) return json({ ok: false, error: "pass" }, 403);

    const exp = parseInt(parts[0], 10);
    const ray = parts[1];
    const sig = parts[2];
    if (!exp || !ray || !sig) return json({ ok: false, error: "pass" }, 403);
    if (!/^[0-9a-f]{6,16}$/.test(ray) || !/^[0-9a-f]{64}$/.test(sig))
      return json({ ok: false, error: "pass" }, 403);

    const now = Math.floor(Date.now() / 1000);
    if (exp <= now + 30) return json({ ok: false, error: "pass" }, 403);
    if (exp > now + PASS_TTL + 300) return json({ ok: false, error: "pass" }, 403);

    if (!(await verifyPass(exp, ray, sig, env))) return json({ ok: false, error: "pass" }, 403);
    return json({ ok: true, exp }, 200);
  }

  // ---- выдача нового пропуска -----------------------------------------
  let token = "";
  let ray = "";
  try {
    token = String(body?.token ?? "").trim();
    const given = String(body?.id ?? "").trim().toLowerCase();
    ray = /^[0-9a-f]{6,16}$/.test(given) ? given : "";
  } catch {
    ray = "";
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
    // Ошибка настройки — наша вина, но пускать всех нельзя: именно так
    // шлюз однажды и открылся настежь. Отдаём config, страница показывает
    // код проверки и просит написать нам.
    //
    // codes отдаём наружу: по ним видно, что именно сломалось —
    // invalid-hostname (домен не добавлен в виджет) или
    // invalid-input-secret (в переменных Cloudflare лежит не тот секрет).
    // Без этого «проблема на нашей стороне» ничего не говорит.
    if (list.includes("invalid-hostname") || list.includes("invalid-input-secret")) {
      console.log("[gate] " + ray + " config: " + why + " host=" + (verdict.hostname || "?"));
      return json({ ok: false, error: "config", ray, codes: why, host: verdict.hostname || "" }, 503);
    }
    console.log("[gate] " + ray + " captcha: " + why);
    return json({ ok: false, error: "captcha", ray }, 403);
  }

  // ---- токен настоящий: проверяем, что он от нашей страницы --------------
  // action задаёт страница при отрисовке виджета (data-action / action в
  // render). Если Cloudflare его вернул, он обязан совпасть. Пустой action
  // значит, что страница отрисовала виджет без action — так бывает со
  // старым кэшем браузера; не запираем за это сайт, но пишем в лог.
  const action = String(verdict.action || "");
  if (action && action !== "gate") {
    console.log("[gate] " + ray + " action: " + action);
    return json({ ok: false, error: "captcha", ray }, 403);
  }
  if (!action) console.log("[gate] " + ray + " action: пусто (старая страница?)");

  // Домен проверяем только если список задан в переменных Cloudflare.
  // Пустой TURNSTILE_HOSTNAMES = проверку домена не включаем: иначе легко
  // запереть сайт из-за забытой запятой.
  const hosts = String(env.TURNSTILE_HOSTNAMES || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (hosts.length && !hosts.includes(String(verdict.hostname || "").toLowerCase())) {
    console.log("[gate] " + ray + " hostname: " + verdict.hostname);
    return json({ ok: false, error: "captcha", ray }, 403);
  }

  const exp = Math.floor(Date.now() / 1000) + PASS_TTL;
  const sig = await sign(exp, ray, env);
  console.log("[gate] " + ray + " ok");

  return new Response(JSON.stringify({ ok: true, exp, ray, sig }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      // Без HttpOnly: клиентский сторож (gate.js) должен видеть пропуск,
      // иначе он будет гонять человека по кругу. Подделать пропуск нельзя —
      // подпись сверяет этот же обработчик (action "verify").
      "Set-Cookie":
        COOKIE + "=" + encodeURIComponent(exp + "." + ray + "." + sig) +
        "; Path=/; Max-Age=" + PASS_TTL + "; Secure; SameSite=Lax",
    },
  });
}
