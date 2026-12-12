/* Шлюз сайта TITEL: без пройденной проверки Turnstile дальше не пускаем.
 *
 * СЕЙЧАС ВЫКЛЮЧЕН (ENABLED = false, см. ниже): секрет Turnstile на сервере
 * неверный, проверка отвечала «config», и шлюз fail-closed запирал весь сайт.
 * Код оставлен целиком — когда секрет починим, достаточно вернуть true.
 *
 * Подключается в <head> каждой страницы ДО остальных скриптов: если пропуска
 * нет, страница даже не начнёт грузить картинки и скрипты, а сразу уйдёт на
 * gate.html. Так бот, который просто дёргает index.html, получает шлюз.
 *
 * Пропуск — cookie efe_gate=<срок>.<код>.<подпись>. Подпись считает серверное
 * окружение: на Cloudflare Pages — функция /api/gate (файл
 * functions/api/gate.js), на статическом хостинге — edge-функция Supabase
 * site-gate. Ключ живёт только на сервере.
 *
 * ВАЖНО, чем это отличается от прежней версии. Раньше здесь проверялся
 * только срок из cookie. Значит, любой мог написать из консоли
 * efe_gate=<число в будущем>..что-угодно — и шлюз его пускал: подпись-то
 * никто не смотрел. Теперь страница после разбора cookie спрашивает сервер
 * («verify»): подпись верна? Пока ответа нет — страница скрыта, а если
 * подпись не сошлась, cookie стирается и человек уходит на проверку.
 * Подделать пропуск из консоли больше нельзя: ключ только на сервере.
 *
 * Отдельно считается бездействие: если человек не открывал страницы сайта
 * 5 минут, проверка идёт заново. Время последнего визита хранится в
 * localStorage — оно нужно только для этого решения.
 */
(function () {
  'use strict';

  var COOKIE = 'efe_gate';
  var LAST_KEY = 'efe_gate_last';
  var OK_KEY = 'efe_gate_ok';
  var IDLE_MS = 5 * 60 * 1000;
  // Сколько ждём ответ сервера. Дольше — считаем, что связи нет, и не
  // показываем страницу: «не смогли проверить» не значит «пускаем».
  var ASK_MS = 6000;

  // Главный выключатель. Выключить можно только вручную и осознанно:
  // тогда шлюз не мешает вообще, но и не защищает.
  //
  // 12.12.2026: выключался, пока TURNSTILE_SECRET на сервере был неверным.
  // Секрет починен, но виджет Turnstile отклоняет домен сайта — проверку
  // пройти нельзя, поэтому шлюз снова выключен. Включим, когда домен
  // появится в настройках виджета и проверка пройдёт вживую.
  var ENABLED = false;

  var SUPABASE_URL = 'https://fgzngrvhahgigwnygerq.supabase.co';
  // Ключ публичный, тот же, что на остальных страницах: он только говорит
  // Supabase, к какому проекту идёт запрос. Секретов здесь нет.
  var SUPABASE_KEY = 'sb_publishable_YYOatwvrCGIMRC8SMG9DYw_x9f5FZWj';

  // Локальная разработка: Cloudflare не признаёт 127.0.0.1 для этого
  // виджета, и проверка там не проходит никогда. На своём компьютере
  // шлюз не нужен — он только мешает смотреть страницы.
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;

  if (!ENABLED) return;

  // Страницы, которые открываются без проверки: юридические (на них ведут
  // ссылки из лаунчера и магазинов), правила и поддержка — на них человек
  // попадает именно тогда, когда что-то сломалось, и запирать их проверкой
  // значит запирать единственный путь к помощи. Обе формы адреса:
  // Cloudflare отдаёт /gate.html как /gate.
  var FREE = [
    'gate', 'gate.html',
    'license', 'license.html',
    'privacy', 'privacy.html',
    'rules', 'rules.html',
    'call', 'call.html'
  ];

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

  function clearPass() {
    document.cookie = COOKIE + '=; path=/; max-age=0';
    try { localStorage.removeItem(LAST_KEY); } catch (e) {}
    try { sessionStorage.removeItem(OK_KEY); } catch (e) {}
  }

  function stor(key) {
    try { return sessionStorage.getItem(key) || ''; } catch (e) { return ''; }
  }

  function keep(key, value) {
    try { sessionStorage.setItem(key, value); } catch (e) {}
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

  // Страница скрыта, пока сервер не подтвердил пропуск: иначе на медленной
  // сети контент успевает отрисоваться до проверки, и смысл шлюза теряется.
  function hide() {
    try {
      document.documentElement.style.visibility = 'hidden';
    } catch (e) {}
  }

  function show() {
    try {
      document.documentElement.style.visibility = '';
    } catch (e) {}
  }

  // Куда вернуть после проверки: текущая страница с якорем и параметрами.
  function gateRedirect() {
    var next = location.pathname + location.search + location.hash;
    var hop = '{}';
    try { hop = sessionStorage.getItem('efe_gate_hop') || '{}'; } catch (e) {}
    var n = 0;
    var start = 0;
    try {
      var s = JSON.parse(hop);
      start = Number(s.t) || 0;
      n = Number(s.n) || 0;
    } catch (e) {}
    if (!start || Date.now() - start > 20000) {
      start = Date.now();
      n = 0;
    }
    n++;
    try {
      sessionStorage.setItem('efe_gate_hop', JSON.stringify({ t: start, n: n }));
    } catch (e) {}
    // Три витка за 20 секунд — пропуск не принимается. Стираем его сами,
    // чтобы следующий заход показал проверку, а не гонял по кругу.
    var loop = n > 3;
    if (loop) clearPass();
    location.replace(gateUrl + '?next=' + encodeURIComponent(next) + (loop ? '&loop=1' : ''));
  }

  var raw = readCookie(COOKIE);
  if (!raw) {
    gateRedirect();
    return;
  }

  var exp = parseInt(raw.split('.')[0], 10);
  // 30 секунд запаса: часы у людей расходятся, а лишний круг проверки
  // из-за пары секунд раздражает.
  if (!exp || exp * 1000 <= Date.now() + 30000) {
    gateRedirect();
    return;
  }

  var last = lastSeen();
  if (last > 0 && Date.now() - last > IDLE_MS) {
    gateRedirect();
    return;
  }

  // Уже подтверждали этот же пропуск в этой вкладке — второй раз не гоняем.
  if (stor(OK_KEY) === raw) {
    touch();
    try { sessionStorage.removeItem('efe_gate_hop'); } catch (e) {}
    return;
  }

  // ---- проверка подписи на сервере -------------------------------------
  hide();

  function ask(url, withKey) {
    var headers = { 'Content-Type': 'application/json' };
    if (withKey) {
      headers.apikey = SUPABASE_KEY;
      headers.Authorization = 'Bearer ' + SUPABASE_KEY;
    }
    var ctl = null;
    var timer = 0;
    if (typeof AbortController === 'function') {
      ctl = new AbortController();
      timer = setTimeout(function () {
        try { ctl.abort(); } catch (e) {}
      }, ASK_MS);
    }
    return fetch(url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ verify: raw }),
      cache: 'no-store',
      signal: ctl ? ctl.signal : undefined
    }).then(function (r) {
      if (timer) clearTimeout(timer);
      // 404/405/501 — такой функции здесь нет (статический хостинг).
      if (r.status === 404 || r.status === 405 || r.status === 501) return null;
      return r.json().catch(function () { return { ok: false, error: 'status' }; });
    }, function () {
      if (timer) clearTimeout(timer);
      throw new Error('net');
    });
  }

  ask(base + 'api/gate', false)
    .then(function (res) {
      // На Cloudflare функция есть — её ответ окончательный.
      if (res !== null) return res;
      return ask(SUPABASE_URL + '/functions/v1/site-gate', true);
    })
    .then(function (res) {
      if (!res || res.ok !== true) {
        // Пропуск не наш или испорчен — стираем и на проверку.
        clearPass();
        gateRedirect();
        return;
      }
      keep(OK_KEY, raw);
      touch();
      try { sessionStorage.removeItem('efe_gate_hop'); } catch (e) {}
      show();
    })
    .catch(function () {
      // Связи нет — проверить не смогли. Это не повод пускать: страница
      // уходит на шлюз, где видно, что происходит, и есть код проверки.
      gateRedirect();
    });
})();
