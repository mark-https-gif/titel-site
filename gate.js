/* Шлюз сайта TITEL: без пройденной проверки Turnstile дальше не пускаем.
 *
 * Подключается в <head> каждой страницы ДО остальных скриптов: если пропуска
 * нет, страница даже не начнёт грузить картинки и скрипты, а сразу уйдёт на
 * gate.html. Так бот, который просто дёргает index.html, получает шлюз.
 *
 * Пропуск — cookie efe_gate=<срок>.<ray>.<подпись>. Подпись считает серверное
 * окружение: на Cloudflare Pages — функция /api/gate (файл
 * functions/api/gate.js), на статическом хостинге — edge-функция Supabase
 * site-gate. Ключ живёт только на сервере. Здесь проверяется только срок:
 * браузер не может проверить HMAC, но и продлить пропуск правкой cookie
 * тоже не выйдет — подпись не сойдётся на сервере.
 *
 * Отдельно считается бездействие: если человек не открывал страницы сайта
 * 5 минут, проверка идёт заново. Время последнего визита хранится в
 * localStorage — оно нужно только для этого решения.
 */
(function () {
  'use strict';

  var COOKIE = 'efe_gate';
  var LAST_KEY = 'efe_gate_last';
  var IDLE_MS = 5 * 60 * 1000;

  // Главный выключатель. Пока в Supabase нет секрета TURNSTILE_SECRET,
  // шлюз проверить токен не может — и тогда он не должен запирать сайт.
  // Включить: поставить true, когда секрет добавлен (и проверка пройдена).
  var ENABLED = true;

  // Локальная разработка: Cloudflare не признаёт 127.0.0.1 для этого
  // виджета, и проверка там не проходит никогда. На своём компьютере
  // шлюз не нужен — он только мешает смотреть страницы.
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;

  if (!ENABLED) return;

  // Страницы, которые открываются без проверки: юридические (на них ведут
  // ссылки из лаунчера и магазинов) и сам шлюз. Обе формы адреса: Cloudflare
  // отдаёт /gate.html как /gate.
  var FREE = ['gate', 'gate.html', 'license', 'license.html', 'privacy', 'privacy.html'];

  var page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  if (FREE.indexOf(page) >= 0) return;

  // База сайта — из адреса самого скрипта, чтобы работать и в подкаталоге
  // (github.io/репозиторий/), и на своём домене.
  var me = document.currentScript;
  var base = me && me.src ? me.src.replace(/[?#].*$/, '').replace(/[^/]*$/, '') : '/';
  var gateUrl = base + 'gate.html';

  function readCookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function passOk() {
    var raw = readCookie(COOKIE);
    if (!raw) return false;
    var exp = parseInt(raw.split('.')[0], 10);
    // 30 секунд запаса: часы у людей расходятся, а лишний круг проверки
    // из-за пары секунд раздражает.
    return !!exp && exp * 1000 > Date.now() + 30000;
  }

  function lastSeen() {
    try {
      return Number(localStorage.getItem(LAST_KEY)) || 0;
    } catch (e) {
      return 0;
    }
  }

  function touch() {
    try {
      localStorage.setItem(LAST_KEY, String(Date.now()));
    } catch (e) {}
  }

  var last = lastSeen();
  var idle = last > 0 && Date.now() - last > IDLE_MS;

  if (passOk() && !idle) {
    touch();
    // Пропуск принят — счётчик переходов шлюза больше не нужен.
    try { sessionStorage.removeItem('efe_gate_hop'); } catch (e) {}
    return;
  }

  // Куда вернуть после проверки: текущая страница с якорем и параметрами.
  var next = location.pathname + location.search + location.hash;
  location.replace(gateUrl + '?next=' + encodeURIComponent(next));
})();
