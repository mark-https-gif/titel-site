// Шлюз на уровне сервера (Cloudflare Pages Function).
//
// Это то, чего не может GitHub Pages: проверка происходит ДО выдачи файлов.
// Пока у посетителя нет пропуска, вместо index.html он получает страницу
// проверки — то есть curl без браузера и без Turnstile видит только её.
//
// Пропуск — cookie efe_gate вида <срок>.<код>.<подпись>. Подпись считается
// HMAC-SHA256 ключом из GATE_KEY (или TURNSTILE_SECRET, если GATE_KEY нет).
// Ключ живёт только в переменных окружения Cloudflare.
//
// Проверяем страницы, а не файлы ресурсов: без стилей и картинок шлюз сам
// себя сломает. Раньше я смотрел на заголовок Accept, но это дыра: curl по
// умолчанию присылает Accept: */*, и тогда бот получал бы index.html. Теперь
// наоборот — пропускаем по расширению файла, а всё остальное (страницы,
// адреса без расширения, «/») закрыто.

const COOKIE = "efe_gate";

// Страницы, доступные без проверки: сам шлюз и юридические документы
// (на них ведут ссылки из лаунчера и магазинов).
//
// В списке обе формы адреса: Cloudflare Pages отдаёт /gate.html как /gate
// (308 без .html), и если знать только одну форму, шлюз зациклится на себе.
const FREE = ["/gate", "/gate.html", "/license", "/license.html", "/privacy", "/privacy.html"];

function isFree(pathname) {
  const p = pathname.replace(/\/+$/, "") || "/";
  return FREE.includes(p);
}

// Файлы ресурсов — отдаём как есть.
const ASSET = /\.(css|js|mjs|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|mp3|ogg|wav|mp4|webm|zip|txt|map|webmanifest)$/i;

async function hmacKey(env) {
  const secret = env.GATE_KEY || env.TURNSTILE_SECRET || "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("efe-gate|" + secret));
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
}

function hex(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

function readCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  const m = raw.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
  return m ? decodeURIComponent(m[1]) : "";
}

async function passOk(request, env) {
  const value = readCookie(request, COOKIE);
  if (!value) return false;

  const parts = value.split(".");
  if (parts.length !== 3) return false;

  const exp = parseInt(parts[0], 10);
  const ray = parts[1];
  const sig = parts[2];
  if (!exp || !ray || !sig) return false;

  // 30 секунд запаса на расхождение часов.
  if (exp * 1000 <= Date.now() + 30000) return false;

  try {
    const key = await hmacKey(env);
    const data = new TextEncoder().encode("v1|" + exp + "|" + ray);
    const ok = await crypto.subtle.verify("HMAC", key, Uint8Array.from(sig.match(/../g).map((h) => parseInt(h, 16))), data);
    return ok;
  } catch {
    return false;
  }
}

// Один раз на изолят проверяем, что секрет вообще рабочий. Cloudflare
// отличает «плохой токен» от «неверный секрет»: на заведомо мусорный токен
// с рабочим секретом приходит invalid-input-response, а с неверным —
// invalid-input-secret. Если секрет неверный, проверку не пройдёт НИКТО,
// и запирать из-за этого сайт нельзя — пускаем всех и кричим в лог.
let secretOk = null;
let secretOkFor = "";
async function configOk(env) {
  if (secretOk !== null && secretOkFor === env.TURNSTILE_SECRET) return secretOk;
  secretOkFor = env.TURNSTILE_SECRET;
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET);
  form.set("response", "x");
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
    });
    const v = await r.json();
    const codes = v["error-codes"] || [];
    secretOk = !codes.includes("invalid-input-secret");
  } catch {
    // Сеть до Cloudflare не ответила — не повод открывать сайт настежь.
    secretOk = true;
  }
  if (!secretOk) console.log("[gate] config: TURNSTILE_SECRET неверный — шлюз пропускает всех");
  return secretOk;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);

  // Аварийный выключатель: одна переменная в Cloudflare — и шлюз пропускает
  // всех. Нужен, если проверка сломалась: сайт важнее проверки.
  if (env.GATE_OFF === "1") return next();

  // Без секрета проверить токен нечем — запирать из-за этого сайт нельзя.
  if (!env.TURNSTILE_SECRET) return next();

  // Страницы, которые отдаются без проверки.
  if (isFree(url.pathname)) return next();

  // Функции шлюза (/api/gate) не гоняем через сам шлюз.
  if (url.pathname.startsWith("/api/")) return next();

  // Стили, картинки, шрифты, архивы — обычные файлы, их не запираем.
  if (ASSET.test(url.pathname)) return next();

  if (await passOk(request, env)) return next();

  if (!(await configOk(env))) return next();

  const back = url.pathname + url.search;
  return new Response(null, {
    status: 302,
    headers: {
      // Без .html: иначе Cloudflare сначала ответит 308, и выйдет лишний круг.
      Location: "/gate?next=" + encodeURIComponent(back),
      "Cache-Control": "no-store",
    },
  });
}