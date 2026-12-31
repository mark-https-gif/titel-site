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

// Главный выключатель шлюза. 12.12.2026 проверено вживую: виджет Turnstile
// знает домен titel-site.pages.dev, секрет в переменных Pages — от этого же
// виджета, пропуск подписывается.
//
// 12.12.2026 (позже): выключен по просьбе владельца — проверка мешала
// входить на сайт.
// 01.01.2027: секрет Turnstile исправлен, шлюз снова включён.
const GATE_ENABLED = true;

// Страницы, доступные без проверки: сам шлюз, юридические документы (на них
// ведут ссылки из лаунчера и магазинов), правила и поддержка (call.html):
// человек идёт туда, когда что-то сломалось, и проверка там только мешает.
//
// В списке обе формы адреса: Cloudflare Pages отдаёт /gate.html как /gate
// (308 без .html), и если знать только одну форму, шлюз зациклится на себе.
const FREE = [
  "/gate", "/gate.html",
  "/beta", "/beta.html",
  "/license", "/license.html",
  "/privacy", "/privacy.html",
  "/rules", "/rules.html",
  "/call", "/call.html",
];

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

// Раньше здесь была «страховка»: если секрет неверный — пускаем всех, чтобы
// не запереть сайт. На практике это превращало шлюз в украшение: ровно так
// сайт и открылся настежь при неверном TURNSTILE_SECRET. Теперь решение
// принимается один раз и в обратную сторону: секрет неверный — сайт закрыт,
// в лог пишется причина, а включить всех можно только осознанно, поставив
// GATE_OFF=1 в переменных Cloudflare.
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
    // Сеть до Cloudflare не ответила — считаем, что проверить не можем.
    // Это не «секрет плохой»: не кэшируем результат и не пускаем всех.
    return true;
  }
  if (!secretOk)
    console.log("[gate] config: TURNSTILE_SECRET неверный — шлюз закрыт, нужен Secret Key");
  return secretOk;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);

  // Шлюз выключен — отдаём всё как есть.
  if (!GATE_ENABLED) return next();

  // Аварийный выключатель: одна переменная в Cloudflare — и шлюз пропускает
  // всех. Нужен, если проверка сломалась: сайт важнее проверки.
  if (env.GATE_OFF === "1") return next();

  // Без секрета проверить токен нечем. Пускать всех молча нельзя — это
  // ровно та дыра, из-за которой шлюз и открывался. Отдаём страницу шлюза:
  // на ней видно код проверки и написано, куда писать.
  if (!env.TURNSTILE_SECRET) {
    console.log("[gate] config: нет TURNSTILE_SECRET — проверка невозможна");
    const back0 = url.pathname + url.search;
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/gate?next=" + encodeURIComponent(back0),
        "Cache-Control": "no-store",
      },
    });
  }

  // Страницы, которые отдаются без проверки.
  if (isFree(url.pathname)) return next();

  // Функции шлюза (/api/gate) не гоняем через сам шлюз.
  if (url.pathname.startsWith("/api/")) return next();

  // Стили, картинки, шрифты, архивы — обычные файлы, их не запираем.
  if (ASSET.test(url.pathname)) return next();

  if (await passOk(request, env)) return next();

  // Секрет неверный — проверку пройти не может никто. Раньше здесь стояло
  // `return next()`, то есть пропуск всех: шлюз открывался настежь, и это
  // не гипотеза — так и случилось. Теперь человек попадает на шлюз, видит
  // код проверки и пишет нам, а в лог идёт понятная причина.
  if (!(await configOk(env))) {
    const backCfg = url.pathname + url.search;
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/gate?next=" + encodeURIComponent(backCfg) + "&loop=1",
        "Cache-Control": "no-store",
      },
    });
  }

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