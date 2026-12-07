/* Общее для account.html и mods.html: Supabase, проверка входа, код для игры.
 *
 * Подключать после supabase-js и session.js:
 *   <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
 *   <script src="session.js"></script>
 *   <script src="account-common.js"></script>
 */
(function () {
  'use strict';

  const SUPABASE_URL = 'https://fgzngrvhahgigwnygerq.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_YYOatwvrCGIMRC8SMG9DYw_x9f5FZWj';

  const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  // Сессия живёт 7 дней без захода — как на главной и в login.html.
  efeSession.init(sb);

  function displayName(u) {
    if (!u) return 'Игрок';
    const m = u.user_metadata || {};
    return m.display_name || m.full_name || m.user_name || u.email || 'Игрок';
  }

  function avatarUrl(u) {
    if (!u) return '';
    const m = u.user_metadata || {};
    return m.avatar_url || '';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' Б';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
    return (n / (1024 * 1024)).toFixed(1) + ' МБ';
  }

  function fmtDate(s) {
    if (!s) return '';
    const d = new Date(s);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  // Одноразовый игровой токен: сайт -> код -> redeem. Токен нужен, чтобы
  // сменить пароль и в лаунчере (efe-auth), и удалить аккаунт целиком.
  async function gameToken() {
    const { data, error } = await sb.rpc('create_game_code');
    if (error || !data || !data.ok) {
      throw new Error('код: ' + ((error && error.message) || (data && data.error) || 'неизвестно'));
    }
    const { data: r, error: e } = await sb.rpc('redeem_game_code', { p_code: data.code });
    if (e || !r || !r.ok) {
      throw new Error('вход: ' + ((e && e.message) || (r && r.error) || 'неизвестно'));
    }
    return r.token;
  }

  // Вызов efe-auth (launcher_credentials / удаление аккаунта).
  async function efeAuth(payload) {
    const r = await fetch(SUPABASE_URL + '/functions/v1/efe-auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    let data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    return data || { ok: false, error: 'server' };
  }

  // Требует вход. Если сессии нет — уводит на login.html с возвратом сюда.
  async function requireUser() {
    const { data } = await sb.auth.getSession();
    const session = data && data.session;
    if (!session || !session.user) {
      const here = (location.pathname.split('/').pop() || 'account.html');
      location.replace('login.html?next=' + encodeURIComponent(here));
      return null;
    }
    efeSession.hit(session.user.email);
    return { session: session, user: session.user };
  }

  // Безопасный адрес возврата: только локальная .html-страница.
  function safeNext(raw) {
    const s = String(raw || '');
    return /^[a-z0-9_-]+\.html$/i.test(s) ? s : '';
  }

  window.EFE = {
    sb: sb,
    url: SUPABASE_URL,
    key: SUPABASE_KEY,
    requireUser: requireUser,
    gameToken: gameToken,
    efeAuth: efeAuth,
    displayName: displayName,
    avatarUrl: avatarUrl,
    safeNext: safeNext,
    esc: esc,
    fmtBytes: fmtBytes,
    fmtDate: fmtDate,
  };
})();
