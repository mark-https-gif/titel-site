// Escape From Eric — отдельный сайт игры.
// Ссылка на сайт студии настраивается здесь: при публикации на отдельном
// домене поменяй companySite. Локально используется соседняя папка.
(function () {
  'use strict';

  var CONFIG = {
    companySite: 'https://titel-company.pages.dev/'
  };

  var local = location.protocol === 'file:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var companyBase = local ? '../TitelCompanySite/' : CONFIG.companySite.replace(/\/?$/, '/');
  document.querySelectorAll('[data-company]').forEach(function (el) {
    el.setAttribute('href', companyBase + (el.getAttribute('data-company') || ''));
  });

  // ---------- шапка и мобильное меню ----------
  var header = document.getElementById('top');
  function onScroll() {
    if (header) header.classList.toggle('scrolled', window.scrollY > 8);
  }
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  var burger = document.getElementById('burger');
  var nav = document.getElementById('nav');
  function closeMenu() {
    if (!nav || !burger) return;
    nav.classList.remove('open');
    burger.classList.remove('active');
    burger.setAttribute('aria-expanded', 'false');
  }
  if (burger && nav) {
    burger.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      burger.classList.toggle('active', open);
      burger.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    nav.querySelectorAll('a').forEach(function (a) { a.addEventListener('click', closeMenu); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenu(); });
    document.addEventListener('click', function (e) {
      if (!nav.contains(e.target) && e.target !== burger && !burger.contains(e.target)) closeMenu();
    });
  }

  var year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  // ---------- лайтбокс для кадров ----------
  var lb = document.getElementById('lightbox');
  var lbImg = document.getElementById('lbImg');
  var lbClose = document.getElementById('lbClose');
  function openLb(src, alt) {
    if (!lb || !lbImg) return;
    lbImg.src = src;
    lbImg.alt = alt || '';
    lb.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeLb() {
    if (!lb) return;
    lb.hidden = true;
    if (lbImg) lbImg.src = '';
    document.body.style.overflow = '';
  }
  document.querySelectorAll('.shot').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var img = btn.querySelector('img');
      openLb(btn.getAttribute('data-full'), img ? img.alt : '');
    });
  });
  if (lbClose) lbClose.addEventListener('click', closeLb);
  if (lb) lb.addEventListener('click', function (e) { if (e.target === lb) closeLb(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && lb && !lb.hidden) closeLb();
  });

  // ---------- поддержка: форма шлёт запись в Supabase feedback ----------
  // Тот же публичный ключ, что и на остальных страницах сайта. Секретов нет,
  // запись разрешена RLS только на добавление строк с ограничением длины.
  var SUPABASE_URL = 'https://fgzngrvhahgigwnygerq.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_YYOatwvrCGIMRC8SMG9DYw_x9f5FZWj';
  var supportForm = document.getElementById('supportForm');
  if (supportForm) {
    var bodyEl = document.getElementById('supportBody');
    var contactEl = document.getElementById('supportContact');
    var msgEl = document.getElementById('supportMsg');
    var sendBtn = document.getElementById('sendSupport');

    function say(text, cls) {
      if (!msgEl) return;
      msgEl.textContent = text;
      msgEl.className = 'msg' + (cls ? ' ' + cls : '');
    }

    supportForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = (bodyEl.value || '').trim();
      if (text.length < 10) { say('Опиши подробнее: минимум 10 символов.', 'bad'); return; }
      if (text.length > 8000) { say('Слишком длинно (максимум 8000).', 'bad'); return; }

      var contact = (contactEl.value || '').trim().slice(0, 200);
      var reportId = 'site-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      var payload = {
        report_id: reportId,
        kind: 'Поддержка',
        body: text,
        contact: contact,
        launcher: 'Сайт',
        machine: (navigator.userAgent || '').slice(0, 120)
      };

      sendBtn.disabled = true;
      say('Отправляю…');
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 12000);
      fetch(SUPABASE_URL + '/rest/v1/feedback', {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': 'Bearer ' + SUPABASE_KEY,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal'
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      }).then(function (r) {
        clearTimeout(timer);
        sendBtn.disabled = false;
        if (!r.ok) {
          return r.text().then(function (t) {
            throw new Error(t || ('HTTP ' + r.status));
          });
        }
        bodyEl.value = '';
        say('Отправлено. Спасибо!', 'ok');
      }).catch(function (err) {
        clearTimeout(timer);
        sendBtn.disabled = false;
        var m = err && err.name === 'AbortError' ? 'Сервер не ответил. Попробуй ещё раз.' : ('Не отправилось: ' + (err && err.message ? err.message : 'ошибка сети'));
        say(m, 'bad');
      });
    });
  }

  // ---------- аркада: змейка с Эриком ----------
  (function () {
    var canvas = document.getElementById('snake');
    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    var scoreEl = document.getElementById('snakeScore');
    var bestEl = document.getElementById('snakeBest');
    var overEl = document.getElementById('snakeOver');
    var startBtn = document.getElementById('snakeStart');

    var CELL = 20;
    var COLS = canvas.width / CELL;
    var ROWS = canvas.height / CELL;
    var state = 'idle'; // idle | run | over
    var snake, dir, nextDir, food, score, acc, last, raf;
    var best = 0;
    try { best = parseInt(localStorage.getItem('efe_snake_best') || '0', 10) || 0; } catch (e) {}
    if (bestEl) bestEl.textContent = String(best);

    function reset() {
      snake = [{ x: 5, y: 8 }, { x: 4, y: 8 }, { x: 3, y: 8 }];
      dir = { x: 1, y: 0 };
      nextDir = { x: 1, y: 0 };
      score = 0;
      acc = 0;
      if (scoreEl) scoreEl.textContent = '0';
      placeFood();
    }
    function placeFood() {
      for (var tries = 0; tries < 200; tries++) {
        var f = { x: (Math.random() * COLS) | 0, y: (Math.random() * ROWS) | 0 };
        var hit = snake.some(function (s) { return s.x === f.x && s.y === f.y; });
        if (!hit) { food = f; return; }
      }
      food = { x: 0, y: 0 };
    }
    function over() {
      state = 'over';
      if (raf) cancelAnimationFrame(raf);
      if (overEl) {
        overEl.classList.remove('hidden');
        overEl.textContent = 'Eric поймал тебя. Счёт: ' + score + '. Нажми «Начать», чтобы ещё раз.';
      }
      if (startBtn) startBtn.textContent = 'Ещё раз';
      if (score > best) {
        best = score;
        try { localStorage.setItem('efe_snake_best', String(best)); } catch (e) {}
        if (bestEl) bestEl.textContent = String(best);
      }
    }
    function step() {
      dir = nextDir;
      var head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
      if (head.x < 0 || head.y < 0 || head.x >= COLS || head.y >= ROWS) { over(); return; }
      for (var i = 0; i < snake.length - 1; i++) {
        if (snake[i].x === head.x && snake[i].y === head.y) { over(); return; }
      }
      snake.unshift(head);
      if (head.x === food.x && head.y === food.y) {
        score++;
        if (scoreEl) scoreEl.textContent = String(score);
        placeFood();
      } else {
        snake.pop();
      }
    }
    function draw() {
      ctx.fillStyle = '#07090b';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // сетка
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.lineWidth = 1;
      for (var gx = 0; gx <= COLS; gx++) {
        ctx.beginPath(); ctx.moveTo(gx * CELL + 0.5, 0); ctx.lineTo(gx * CELL + 0.5, canvas.height); ctx.stroke();
      }
      for (var gy = 0; gy <= ROWS; gy++) {
        ctx.beginPath(); ctx.moveTo(0, gy * CELL + 0.5); ctx.lineTo(canvas.width, gy * CELL + 0.5); ctx.stroke();
      }
      // ключ (еда)
      if (food) {
        ctx.fillStyle = '#e6b45c';
        ctx.beginPath();
        ctx.arc(food.x * CELL + 10, food.y * CELL + 8, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#e6b45c';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(food.x * CELL + 10, food.y * CELL + 12);
        ctx.lineTo(food.x * CELL + 10, food.y * CELL + 19);
        ctx.moveTo(food.x * CELL + 10, food.y * CELL + 15);
        ctx.lineTo(food.x * CELL + 15, food.y * CELL + 15);
        ctx.stroke();
      }
      // змея — Эрик: голова красная, тело серое
      for (var s = snake.length - 1; s >= 0; s--) {
        var seg = snake[s];
        var x = seg.x * CELL, y = seg.y * CELL;
        if (s === 0) {
          ctx.fillStyle = '#ff5a55';
          ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4);
          ctx.fillStyle = '#fff';
          var ex = dir.x !== 0 ? (dir.x > 0 ? 13 : 4) : 10;
          var ey = dir.y !== 0 ? (dir.y > 0 ? 13 : 4) : 5;
          ctx.fillRect(x + ex, y + ey, 3, 3);
          if (dir.x === 0) ctx.fillRect(x + (dir.x > 0 ? 4 : 13), y + (dir.y > 0 ? 4 : 13), 3, 3);
        } else {
          ctx.fillStyle = s % 2 ? '#8f97a1' : '#b3bcc7';
          ctx.fillRect(x + 3, y + 3, CELL - 6, CELL - 6);
        }
      }
    }
    function loop(ts) {
      if (state !== 'run') return;
      if (!last) last = ts;
      acc += ts - last;
      last = ts;
      var speed = Math.max(75, 145 - score * 3.5);
      while (acc >= speed) {
        acc -= speed;
        step();
        if (state !== 'run') break;
      }
      draw();
      if (state === 'run') raf = requestAnimationFrame(loop);
    }
    function start() {
      reset();
      state = 'run';
      last = 0;
      if (overEl) overEl.classList.add('hidden');
      if (startBtn) startBtn.textContent = 'Заново';
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    }
    function setDir(x, y) {
      if (state !== 'run') return;
      if (dir.x + x === 0 && dir.y + y === 0) return;
      if (dir.x === x && dir.y === y) return;
      nextDir = { x: x, y: y };
    }
    document.addEventListener('keydown', function (e) {
      if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
      var k = e.key;
      var map = {
        ArrowUp: [0, -1], w: [0, -1], W: [0, -1], 'ц': [0, -1], 'Ц': [0, -1],
        ArrowDown: [0, 1], s: [0, 1], S: [0, 1], 'ы': [0, 1], 'Ы': [0, 1],
        ArrowLeft: [-1, 0], a: [-1, 0], A: [-1, 0], 'ф': [-1, 0], 'Ф': [-1, 0],
        ArrowRight: [1, 0], d: [1, 0], D: [1, 0], 'в': [1, 0], 'В': [1, 0]
      };
      if (map[k]) {
        if (state === 'run') e.preventDefault();
        setDir(map[k][0], map[k][1]);
      }
    });
    document.querySelectorAll('.arc-pad button').forEach(function (b) {
      b.addEventListener('click', function () {
        var d = b.getAttribute('data-dir');
        if (d === 'up') setDir(0, -1);
        else if (d === 'down') setDir(0, 1);
        else if (d === 'left') setDir(-1, 0);
        else if (d === 'right') setDir(1, 0);
        b.blur();
      });
    });
    if (startBtn) startBtn.addEventListener('click', start);
    // свайпы по полю
    var touchX = 0, touchY = 0;
    canvas.addEventListener('touchstart', function (e) {
      if (e.touches.length) { touchX = e.touches[0].clientX; touchY = e.touches[0].clientY; }
    }, { passive: true });
    canvas.addEventListener('touchend', function (e) {
      if (!e.changedTouches.length) return;
      var dx = e.changedTouches[0].clientX - touchX;
      var dy = e.changedTouches[0].clientY - touchY;
      if (Math.abs(dx) + Math.abs(dy) < 24) return;
      if (Math.abs(dx) > Math.abs(dy)) setDir(dx > 0 ? 1 : -1, 0);
      else setDir(0, dy > 0 ? 1 : -1);
    }, { passive: true });

    reset();
    draw();
  })();

  // ---------- мягкое появление блоков ----------
  if (!('IntersectionObserver' in window)) return;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) return;
  var items = [].slice.call(document.querySelectorAll('main section .wrap > *, main section .wrap .sec-head, footer .foot-grid > *'));
  items.forEach(function (el) { el.classList.add('rev'); });
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      io.unobserve(e.target);
    });
  }, { threshold: 0.08, rootMargin: '0px 0px -30px 0px' });
  items.forEach(function (el, i) {
    el.style.transitionDelay = (Math.min(i % 4, 3) * 55) + 'ms';
    io.observe(el);
  });
})();
