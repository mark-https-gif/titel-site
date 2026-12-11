// Site gate — проверка Cloudflare Turnstile перед входом на сайт TITEL.
//
// Зачем: сайт лежит на GitHub Pages, то есть это чистая статика. Шлюз не
// прячет файлы (index.html всё равно можно запросить напрямую), но отсекает
// ботов и скрипты, которые бьют по сайту пачкой запросов: без пройденной
// проверки страница-шлюз не выдаёт пропуск, и дальше человек не идёт.
//
// Как работает:
//   1. gate.html рисует виджет Turnstile и получает токен от Cloudflare.
//   2. Токен уходит сюда. Здесь он проверяется секретом TURNSTILE_SECRET
//      (в браузер секрет не попадает никогда).
//   3. В ответ уходит пропуск: срок + подпись HMAC. Подпись считается ключом
//      из SUPABASE_SERVICE_ROLE_KEY — он и так есть у функции и не покидает
//      её. Подделать срок в браузере нельзя: без ключа подпись не сойдётся.
//   4. Каждая страница сайта (gate.js) присылает пропуск обратно на action
//      "verify". Только после ответа "подпись верна" страница показывается.
//      Это важно: раньше клиент проверял лишь срок жизни cookie, и пропуск
//      можно было нарисовать руками из консоли браузера.
//
// Секреты: TURNSTILE_SECRET (Cloudflare → Turnstile → Secret Key).
// Без него функция отвечает config и НЕ пускает никого: иначе проверка
// превратилась бы в украшение.

const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const TURNSTILE_SECRET = Deno.env.get("TURNSTILE_SECRET") ?? "";

// Сколько живёт пропуск. Клиент дополнительно требует активности: если
// человек не открывал страницы 5 минут, он проходит проверку заново.
const PASS_TTL = 60 * 60;

// Простая защита от перебора: не больше 20 проверок с одного адреса за
// 10 минут. Счётчик живёт в памяти изолята — это не биллинг Cloudflare,
// но от цикла «долблю эндпоинт» спасает.
const RATE_MAX = 20;
const RATE_WINDOW = 10 * 60 * 1000;

// Проверка готового пропуска стоит на порядок дешевле (без похода в
// Cloudflare), поэтому лимит выше: человек открывает 60 страниц в час.
const VERIFY_MAX = 120;

const hits = new Map<string, number[]>();
const verifies = new Map<string, number[]>();

function cors(origin: string | null): Record<string, string> {
  // Шлюз публичный: пускаем любой источник. Никаких данных, кроме факта
  // «проверка пройдена», здесь нет, поэтому * безопасен.
  return {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...cors(origin),
    },
  });
}

function hex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

// Код проверки: 12 hex-символов. Показывается человеку внизу страницы и
// пишется в лог функции — по нему можно найти, что именно случилось.
function newRay(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return hex(b);
}

async function hmac(exp: number, ray: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("efe-site-gate|" + SERVICE_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const data = new TextEncoder().encode("v1|" + exp + "|" + ray);
  return hex(await crypto.subtle.sign("HMAC", key, data));
}

// Сравнение подписей без утечки по времени. Обычное === выходит из цикла
// на первом несовпадении, и по времени ответа можно подбирать байт за
// байтом. Для HMAC это теоретическая атака, но стоит она в две строки.
function sameSig(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function limited(
  map: Map<string, number[]>,
  ip: string,
  max: number,
): boolean {
  const now = Date.now();
  const list = (map.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW);
  if (list.length >= max) {
    map.set(ip, list);
    return true;
  }
  list.push(now);
  map.set(ip, list);
  // Не даём карте расти бесконечно: чистим старые адреса изредка.
  if (map.size > 5000) {
    for (const [k, v] of map) {
      if (!v.length || now - v[v.length - 1] > RATE_WINDOW) map.delete(k);
    }
  }
  return false;
}

function clientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim()
  );
}

// Проверка уже выданного пропуска. Возвращает null, если это не наш
// формат, иначе true/false по подписи.
async function checkPass(raw: string): Promise<boolean | null> {
  const parts = raw.split(".");
  if (parts.length !== 3) return null;

  const exp = parseInt(parts[0], 10);
  const ray = parts[1];
  const sig = parts[2];
  if (!exp || !ray || !sig) return null;
  if (!/^[0-9a-f]{6,16}$/.test(ray)) return null;
  if (!/^[0-9a-f]{64}$/.test(sig)) return null;

  const now = Math.floor(Date.now() / 1000);
  // Пропуск из прошлого или из слишком далёкого будущего не принимаем:
  // бессрочный пропуск обесценил бы шлюз.
  if (exp <= now + 30) return false;
  if (exp > now + PASS_TTL + 300) return false;

  return sameSig(sig, await hmac(exp, ray));
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors(origin) });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "method" }, 405, origin);
  }

  // Тело читаем один раз: дальше разбираемся, это выдача пропуска или
  // проверка уже имеющегося.
  let body: { token?: unknown; id?: unknown; verify?: unknown } = {};
  try {
    body = await req.json() as typeof body;
  } catch {
    return json({ ok: false, error: "body", ray: newRay() }, 400, origin);
  }

  const ip = clientIp(req);

  // ---- проверка готового пропуска -------------------------------------
  const verify = String(body?.verify ?? "").trim();
  if (verify) {
    if (limited(verifies, ip, VERIFY_MAX)) {
      return json({ ok: false, error: "rate" }, 429, origin);
    }
    if (!SERVICE_KEY) {
      return json({ ok: false, error: "config" }, 503, origin);
    }
    const ok = await checkPass(verify);
    if (ok === true) {
      return json({ ok: true, exp: parseInt(verify.split(".")[0], 10) }, 200, origin);
    }
    return json({ ok: false, error: "pass" }, 403, origin);
  }

  // ---- выдача нового пропуска -----------------------------------------
  let token = "";
  let ray = "";
  token = String(body?.token ?? "").trim();
  const given = String(body?.id ?? "").trim().toLowerCase();
  ray = /^[0-9a-f]{6,16}$/.test(given) ? given : "";
  if (!ray) ray = newRay();

  if (!TURNSTILE_SECRET) {
    // Честно: без секрета проверка не работает. Пускать всех нельзя —
    // тогда шлюз бессмыслен, и об этом лучше узнать сразу, а не думать,
    // что сайт защищён.
    console.log("[gate] " + ray + " config: нет TURNSTILE_SECRET");
    return json({ ok: false, error: "config", ray }, 503, origin);
  }
  if (!SERVICE_KEY) {
    console.log("[gate] " + ray + " config: нет SUPABASE_SERVICE_ROLE_KEY");
    return json({ ok: false, error: "config", ray }, 503, origin);
  }

  if (ip && limited(hits, ip, RATE_MAX)) {
    console.log("[gate] " + ray + " rate: слишком часто");
    return json({ ok: false, error: "rate", ray }, 429, origin);
  }

  // Токен Turnstile — до 2048 символов, живёт 5 минут и одноразовый.
  if (token.length < 10 || token.length > 2048) {
    console.log("[gate] " + ray + " token: длина " + token.length);
    return json({ ok: false, error: "token", ray }, 400, origin);
  }

  const form = new URLSearchParams();
  form.set("secret", TURNSTILE_SECRET);
  form.set("response", token);
  if (ip) form.set("remoteip", ip);

  let verdict: { success?: boolean; "error-codes"?: string[] } = {};
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
    });
    verdict = await r.json();
  } catch (e) {
    console.log("[gate] " + ray + " cloudflare: " + (e instanceof Error ? e.message : "сеть"));
    return json({ ok: false, error: "cloudflare", ray }, 502, origin);
  }

  if (!verdict.success) {
    // Причина от Cloudflare полезна при разборе: «timeout-or-duplicate»
    // значит, что токен уже использован или протух.
    const list = verdict["error-codes"] ?? [];
    const why = list.join(",") || "?";

    // Ошибки конфигурации — наша вина, а не посетителя. Но пускать из-за
    // этого всех нельзя: именно так шлюз однажды и открылся настежь.
    // Отвечаем config, страница шлюза показывает код проверки и просит
    // написать нам — админ по логу находит строку "config: ...".
    if (list.includes("invalid-hostname") || list.includes("invalid-input-secret")) {
      // Диагностика без утечки секрета: длина и класс значения. Самая
      // частая ошибка — в переменную положили sitekey вместо Secret Key.
      const hint = TURNSTILE_SECRET.startsWith("0x")
        ? " | значение начинается с 0x — это sitekey, нужен Secret Key"
        : " | длина " + TURNSTILE_SECRET.length;
      console.log("[gate] " + ray + " config: " + why + hint);
      return json({ ok: false, error: "config", ray }, 503, origin);
    }

    console.log("[gate] " + ray + " captcha: " + why);
    return json({ ok: false, error: "captcha", ray }, 403, origin);
  }

  const exp = Math.floor(Date.now() / 1000) + PASS_TTL;
  console.log("[gate] " + ray + " ok");
  return json({ ok: true, exp, ray, sig: await hmac(exp, ray) }, 200, origin);
});
