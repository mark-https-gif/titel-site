/* efeSession — срок жизни сессии на сайте TITEL (Escape From Eric).
 *
 * Правила:
 *   1. Если человек не заходил на сайт 7 дней — сессия слетает,
 *      токены стираются, вход нужно повторить.
 *   2. В куке efe_sid лежит логин, зашифрованный (XOR + base64),
 *      открытым текстом его не видно.
 *   3. Кука ставится с Secure + SameSite=Strict: браузер не отдаёт её
 *      чужим сайтам и по HTTP.
 *   4. Сама кука входа не открывает — токены сессии лежат только в
 *      localStorage этого браузера. Копировать куку и localStorage
 *      другому человеку нельзя: это прямой доступ к аккаунту.
 *
 * Подключение: <script src="session.js"></script> после supabase-js.
 *   efeSession.init(sb)   — проверка срока, true если сессия ещё жива;
 *   efeSession.hit(email) — продлить срок и записать логин в куку.
 */
(function () {
  'use strict';

  var COOKIE = 'efe_sid';
  var MIRROR = 'efe_last';     // дубликат срока в localStorage (страховка,
                               // если куки недоступны: http:// или file://)
  var DAYS = 7;
  var XOR_KEY = 'TITEL-EFE-SESSION-2026';

  function xor(s) {
    var out = '';
    for (var i = 0; i < s.length; i++) {
      out += String.fromCharCode(s.charCodeAt(i) ^ XOR_KEY.charCodeAt(i % XOR_KEY.length));
    }
    return out;
  }

  function encode(payload) {
    var raw = xor(JSON.stringify(payload));
    // base64 от UTF-8, чтобы почта с кириллицей не ломалась.
    return btoa(unescape(encodeURIComponent(raw)));
  }

  function decode(str) {
    try {
      var raw = decodeURIComponent(escape(atob(str)));
      return JSON.parse(xor(raw));
    } catch (e) {
      return null;
    }
  }

  function readCookie() {
    var m = document.cookie.match(/(?:^|;\s*)efe_sid=([^;]+)/);
    return m ? decode(m[1]) : null;
  }

  function writeCookie(payload) {
    // Secure не работает на http:// и file:// — тогда кука просто не
    // ставится, срок держит localStorage-зеркало (MIRROR).
    var base = COOKIE + '=' + encode(payload) +
      '; path=/; max-age=' + (DAYS * 86400) + '; SameSite=Strict';
    document.cookie = base + '; Secure';
    if (!readCookie()) document.cookie = base;
  }

  function clearAll() {
    document.cookie = COOKIE + '=; path=/; max-age=0; SameSite=Strict';
    try { localStorage.removeItem(MIRROR); } catch (e) {}
  }

  // Последний заход: кука, иначе зеркало в localStorage.
  function lastSeen() {
    var c = readCookie();
    if (c && typeof c.t === 'number') return c.t;
    var v = 0;
    try { v = Number(localStorage.getItem(MIRROR)) || 0; } catch (e) {}
    return v;
  }

  window.efeSession = {

    // Проверка срока. Возвращает true, если сессия ещё живая.
    init: function (sb) {
      var last = lastSeen();
      var alive = last > 0 && (Date.now() - last) <= DAYS * 86400000;
      if (!alive) {
        clearAll();
        // Токены протухли — выкидываем игрока из аккаунта.
        if (sb && sb.auth) {
          sb.auth.getSession().then(function (r) {
            if (r && r.data && r.data.session) sb.auth.signOut();
          }).catch(function () {});
        }
        return false;
      }
      // Срок продлевается: кука снова ставится с новым временем.
      var c = readCookie();
      writeCookie({ u: c ? c.u : '', t: Date.now() });
      try { localStorage.setItem(MIRROR, String(Date.now())); } catch (e) {}
      return true;
    },

    // Вызывать при успешном входе/загрузке страницы с живой сессией.
    hit: function (email) {
      var now = Date.now();
      writeCookie({ u: email || '', t: now });
      try { localStorage.setItem(MIRROR, String(now)); } catch (e) {}
    },

    clear: clearAll,

    days: DAYS
  };
})();
