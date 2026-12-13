/* Голосовой звонок с сайта на телефон сотрудника.
 *
 * Как устроено:
 *   1. Сайт просит сервер начать звонок — получает callId и token.
 *   2. Сервер рассылает входящий всем сотрудникам на связи.
 *   3. Сотрудник жмёт «Ответить» в приложении.
 *   4. Сайт узнаёт об этом опросом статуса (раз в секунду) и включает звук.
 *
 * Звук идёт через сервер: сайт пишет свой голос в /api/call/up и читает
 * голос сотрудника из /api/call/down. Формат — PCM 16 бит, 16 кГц, моно.
 * Такой же, как в приложении, поэтому перекодировать ничего не нужно.
 *
 * Почему опрос, а не WebSocket: сайт статический, WebSocket держать негде.
 * Секунда задержки на «ответили» — незаметно, звук при этом идёт сразу.
 */
(function () {
  'use strict';

  // Адрес голосового сервера. HTTPS обязателен: со страницы https
  // браузер блокирует запросы к http как небезопасные.
  var SERVER = 'https://pal-encryption-configured-tobacco.trycloudflare.com';

  var RATE = 16000;
  var FRAME = 3200; // 100 мс

  function CallVoice(opts) {
    opts = opts || {};
    this.server = opts.server || SERVER;
    this.onState = opts.onState || function () {};
    this.onLevel = opts.onLevel || function () {};

    this.callId = '';
    this.token = '';
    this.active = false;

    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.source = null;

    this.sending = false;
    this.receiving = false;

    this.playQueue = [];
    this.playAt = 0;
    this.pending = new Int16Array(0);

    this.pollTimer = 0;
    this.downAbort = null;
  }

  // ------------------------------------------------------------- служебное

  CallVoice.prototype.state = function (s, extra) {
    try { this.onState(s, extra || null); } catch (e) {}
  };

  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      cache: 'no-store'
    }).then(function (r) { return r.json().catch(function () { return { ok: false }; }); });
  }

  // -------------------------------------------------------------- создание

  // Начать звонок. Возвращает Promise<{ok, callId, staff}>.
  CallVoice.prototype.start = function (name, topic) {
    var self = this;

    return post(this.server + '/api/call/start', { name: name, topic: topic })
      .then(function (r) {
        if (!r || !r.ok) throw new Error((r && r.error) || 'сервер не принял звонок');
        self.callId = r.callId;
        self.token = r.token;
        return r;
      });
  };

  // Ждать ответа сотрудника. Как только ответили — включить звук.
  CallVoice.prototype.waitAnswer = function (onAnswered, onGiveUp) {
    var self = this;
    var started = Date.now();
    var LIMIT = 60 * 1000; // минута: дольше держать линию незачем

    this.stopPoll();

    this.pollTimer = setInterval(function () {
      if (!self.callId) return;

      if (Date.now() - started > LIMIT) {
        self.stopPoll();
        if (onGiveUp) onGiveUp('timeout');
        return;
      }

      fetch(self.server + '/api/call/status?call=' + encodeURIComponent(self.callId) +
            '&token=' + encodeURIComponent(self.token), { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (!r || !r.ok) return;

          if (r.status === 'active') {
            self.stopPoll();
            if (onAnswered) onAnswered(r.answeredBy);
          } else if (r.status === 'rejected') {
            self.stopPoll();
            if (onGiveUp) onGiveUp('rejected');
          } else if (r.status === 'ended') {
            self.stopPoll();
            if (onGiveUp) onGiveUp('ended');
          }
        })
        .catch(function () { /* сеть мигнула — попробуем в следующий раз */ });
    }, 1000);
  };

  CallVoice.prototype.stopPoll = function () {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = 0;
    }
  };

  // --------------------------------------------------------------- звук

  // Включить передачу и приём голоса. Требует разрешения на микрофон.
  CallVoice.prototype.connect = function () {
    var self = this;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('браузер не даёт микрофон'));
    }

    return navigator.mediaDevices.getUserMedia({
      audio: {
        // Обработчики выключены намеренно: передаём голос без фильтров.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1
      },
      video: false
    }).then(function (stream) {
      self.stream = stream;
      self.active = true;

      self.ctx = new (window.AudioContext || window.webkitAudioContext)();

      // Микрофон -> процессор -> никуда (нужен только для расчёта кадров).
      self.source = self.ctx.createMediaStreamSource(stream);

      // ScriptProcessor устарел, но работает везде без отдельного файла
      // worklet — а нам важна простота, а не модность.
      self.node = self.ctx.createScriptProcessor(4096, 1, 1);

      self.node.onaudioprocess = function (e) {
        if (!self.active) return;
        var input = e.inputBuffer.getChannelData(0);
        self.push(input);
      };

      self.source.connect(self.node);
      self.node.connect(self.ctx.destination);

      self.startSend();
      self.startReceive();

      return true;
    });
  };

  // Привести частоту браузера к 16 кГц и сложить в очередь отправки.
  CallVoice.prototype.push = function (samples) {
    var resampled = resample(samples, this.ctx.sampleRate, RATE);

    // Копим в общий буфер: кадр должен быть ровно 3200 байт.
    var merged = new Int16Array(this.pending.length + resampled.length);
    merged.set(this.pending, 0);
    merged.set(resampled, this.pending.length);

    var offset = 0;
    var frameSamples = FRAME / 2;

    while (merged.length - offset >= frameSamples) {
      var chunk = merged.subarray(offset, offset + frameSamples);
      offset += frameSamples;

      var bytes = new Uint8Array(FRAME);
      for (var i = 0; i < frameSamples; i++) {
        var s = Math.max(-1, Math.min(1, chunk[i]));
        s = s < 0 ? s * 0x8000 : s * 0x7fff;
        var v = s | 0;
        bytes[i * 2] = v & 0xFF;
        bytes[i * 2 + 1] = (v >> 8) & 0xFF;
      }

      sendFrame(this, bytes);
    }

    this.pending = merged.subarray(offset);
  };

  // Очередь на отправку: если сеть не успевает, старые кадры выбрасываем,
  // чтобы не копить задержку.
  var sendQueue = [];
  var sendingNow = false;

  function sendFrame(self, bytes) {
    if (!self.active) return;

    if (sendQueue.length > 8) sendQueue.shift();
    sendQueue.push({ self: self, bytes: bytes });

    if (sendingNow) return;
    sendingNow = true;
    pumpSend();
  }

  function pumpSend() {
    if (!sendQueue.length) { sendingNow = false; return; }

    var job = sendQueue.shift();
    var self = job.self;

    fetch(self.server + '/api/call/up?call=' + encodeURIComponent(self.callId) +
          '&token=' + encodeURIComponent(self.token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: job.bytes,
      cache: 'no-store'
    }).then(function () {
      pumpSend();
    }, function () {
      // Один кадр потерян — не беда, звук живой.
      pumpSend();
    });
  }

  // Поток с сервера: приходит PCM, играем по мере поступления.
  CallVoice.prototype.startReceive = function () {
    var self = this;
    if (this.receiving) return;
    this.receiving = true;

    this.downAbort = new AbortController();

    fetch(this.server + '/api/call/down?call=' + encodeURIComponent(this.callId) +
          '&token=' + encodeURIComponent(this.token), {
      signal: this.downAbort.signal,
      cache: 'no-store'
    }).then(function (r) {
      if (!r.ok) throw new Error('поток не открылся');

      var reader = r.body.getReader();
      var buf = new Uint8Array(0);
      var first = true;

      function read() {
        return reader.read().then(function (res) {
          if (res.done) return;

          var chunk = res.value;
          var merged = new Uint8Array(buf.length + chunk.length);
          merged.set(buf, 0);
          merged.set(chunk, buf.length);

          // Первый байт — подтверждение открытия потока.
          if (first) { merged = merged.subarray(1); first = false; }

          var off = 0;
          while (merged.length - off >= FRAME) {
            var frame = merged.subarray(off, off + FRAME);
            off += FRAME;
            self.play(frame);
          }

          buf = merged.subarray(off);
          return read();
        });
      }

      return read();
    }).catch(function () {
      if (self.active) self.state('lost');
    });
  };

  // Проиграть кадр PCM. Кадры ставим встык, чтобы не было щелчков.
  CallVoice.prototype.play = function (bytes) {
    if (!this.ctx) return;

    var samples = new Float32Array(FRAME / 2);
    var sum = 0;

    for (var i = 0; i < samples.length; i++) {
      var v = (bytes[i * 2] | (bytes[i * 2 + 1] << 8));
      if (v > 32767) v -= 65536;
      var f = v / 32768;
      samples[i] = f;
      sum += Math.abs(f);
    }

    var level = Math.min(1, (sum / samples.length) * 6);
    try { this.onLevel(level); } catch (e) {}

    var buf = this.ctx.createBuffer(1, samples.length, RATE);
    buf.copyToChannel(samples, 0);

    var src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);

    var now = this.ctx.currentTime;
    if (this.playAt < now) this.playAt = now + 0.02;

    src.start(this.playAt);
    this.playAt += samples.length / RATE;
  };

  // ------------------------------------------------------------ завершение

  CallVoice.prototype.hangup = function () {
    var self = this;

    this.active = false;
    this.stopPoll();

    if (this.downAbort) {
      try { this.downAbort.abort(); } catch (e) {}
      this.downAbort = null;
    }

    if (this.node) {
      try { this.node.disconnect(); } catch (e) {}
      this.node = null;
    }
    if (this.source) {
      try { this.source.disconnect(); } catch (e) {}
      this.source = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach(function (t) { t.stop(); });
      this.stream = null;
    }
    if (this.ctx) {
      try { this.ctx.close(); } catch (e) {}
      this.ctx = null;
    }

    this.receiving = false;
    this.playQueue = [];
    this.pending = new Int16Array(0);

    if (this.callId && this.token) {
      post(this.server + '/api/call/end', { callId: this.callId, token: this.token })
        .catch(function () {});
    }

    this.callId = '';
    this.token = '';
  };

  // ------------------------------------------------------------ пересчёт

  // Линейный пересчёт частоты. Для речи этого достаточно: 48 -> 16 кГц
  // ровно в три раза, и потерь почти нет.
  function resample(input, from, to) {
    if (from === to) {
      var same = new Int16Array(input.length);
      for (var j = 0; j < input.length; j++) {
        var x = Math.max(-1, Math.min(1, input[j]));
        same[j] = (x < 0 ? x * 0x8000 : x * 0x7fff) | 0;
      }
      return same;
    }

    var ratio = from / to;
    var len = Math.floor(input.length / ratio);
    var out = new Int16Array(len);

    for (var i = 0; i < len; i++) {
      var pos = i * ratio;
      var i0 = Math.floor(pos);
      var i1 = Math.min(i0 + 1, input.length - 1);
      var frac = pos - i0;

      var s = input[i0] * (1 - frac) + input[i1] * frac;
      s = Math.max(-1, Math.min(1, s));
      out[i] = (s < 0 ? s * 0x8000 : s * 0x7fff) | 0;
    }

    return out;
  }

  window.CallVoice = CallVoice;
})();
