/*
  Processamento do sinal e contagem de repetições — versão 2.

  Abordagem inspirada no projeto "rep-counter" (github.com/aruntamura/rep-counter),
  reescrita do zero para o RepSensor:

   1. Usa o MÓDULO da aceleração |a|. Ele não muda quando o sensor/celular gira,
      então inclinar o aparelho não vira movimento falso.
   2. Coloca as amostras numa grade de tempo uniforme (50 Hz). O celular entrega
      leituras com intervalos irregulares.
   3. A cada 0,2 s, pega os últimos 30 s e integra por FFT só na faixa das
      repetições (0,2 a 3 Hz): velocidade = 1 integral, deslocamento = 2 integrais.
      Sem deriva e sem a distorção dos filtros com "vazamento".
   4. Cada pico do deslocamento que subiu pelo menos 30% da amplitude típica
      (e mais que a amplitude mínima) e já começou a descer é uma repetição.
      Ela só é contada depois de aparecer em duas atualizações seguidas.
   5. Subida e descida = trechos em que a velocidade fica acima/abaixo de 15%
      do seu pico; as pausas não entram em nenhuma das fases.

  Entrada: amostras brutas no formato do MPU-6050 em ±4 g (8192 = 1 g), tempo em ms.
*/
(function (root) {
  const G = 9.80665;
  const LSB_TO_MS2 = G / 8192;
  const FS = 50;               // Hz da grade uniforme
  const BAND = [0.2, 3.0];     // Hz: faixa das repetições
  const UPDATE_MS = 200;
  const CONFIRM_S = 0.35;
  const PHASE_EDGE = 0.04;  // fração da amplitude cortada nas pontas de cada fase

  // ---------- FFT (radix-2, in-place) ----------
  function fft(re, im, inv) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const a = (inv ? 2 : -2) * Math.PI / len, half = len >> 1;
      for (let k = 0; k < half; k++) {
        const cr = Math.cos(a * k), ci = Math.sin(a * k);
        for (let p = k; p < n; p += len) {
          const q = p + half;
          const xr = re[q] * cr - im[q] * ci, xi = re[q] * ci + im[q] * cr;
          re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi;
        }
      }
    }
    if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  // Ganho da faixa com bordas suaves (cosseno), para não "tocar" (ringing)
  function bandGain(f) {
    const af = Math.abs(f), lo = BAND[0], hi = BAND[1];
    if (af < lo * 0.5 || af > hi * 1.5) return 0;
    let g = 1;
    if (af < lo * 1.5) g *= 0.5 - 0.5 * Math.cos(Math.PI * (af - lo * 0.5) / lo);
    if (af > hi * 0.5) g *= 0.5 + 0.5 * Math.cos(Math.PI * (af - hi * 0.5) / hi);
    return g;
  }

  // Integra x uma vez (velocidade) e duas vezes (deslocamento), só dentro da faixa
  function bandIntegrate(x) {
    const n = x.length;
    let nfft = 1; while (nfft < Math.max(2 * n, 32 * FS)) nfft <<= 1;
    const re = new Float64Array(nfft), im = new Float64Array(nfft);
    re.set(x);
    fft(re, im, false);
    const vr = new Float64Array(nfft), vi = new Float64Array(nfft);
    const dr = new Float64Array(nfft), di = new Float64Array(nfft);
    for (let k = 0; k < nfft; k++) {
      const f = (k <= nfft / 2 ? k : k - nfft) * FS / nfft;
      const g = bandGain(f);
      if (!g || !f) continue;
      const w = 2 * Math.PI * f;
      vr[k] = g * im[k] / w; vi[k] = -g * re[k] / w;              // × 1/(jω)
      dr[k] = -g * re[k] / (w * w); di[k] = -g * im[k] / (w * w); // × 1/(jω)²
    }
    fft(vr, vi, true); fft(dr, di, true);
    return { v: vr.slice(0, n), d: dr.slice(0, n) };
  }

  function percentile(a, q) {
    const s = Float64Array.from(a).sort();
    if (!s.length) return 0;
    const pos = q / 100 * (s.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }

  // Trechos de subida (+1) e descida (-1) a partir da velocidade
  function phases(rate) {
    const peak = percentile(rate.map(Math.abs), 95) || 1e-9;
    const thr = 0.15 * peak, stop = 0.03 * peak, minLen = Math.round(0.25 * FS);
    const runs = [];
    let cur = null;
    for (let i = 0; i < rate.length; i++) {
      const s = rate[i] > thr ? 1 : rate[i] < -thr ? -1 : 0;
      if (!s) continue;
      if (cur && cur.s === s) cur.b = i;
      else { if (cur) runs.push(cur); cur = { s, a: i, b: i }; }
    }
    if (cur) runs.push(cur);
    const out = [];
    for (const r of runs) {
      while (r.a > 0 && r.s * rate[r.a - 1] > stop) r.a--;
      while (r.b < rate.length - 1 && r.s * rate[r.b + 1] > stop) r.b++;
      if (r.b - r.a < minLen) continue;
      const last = out[out.length - 1];
      if (last && last.s === r.s) last.b = r.b; else out.push(r);
    }
    return out;
  }

  class RepProcessor {
    constructor(opts = {}) {
      this.opts = Object.assign({
        minAmp: 0.03,     // m: amplitude mínima de uma repetição
        restTimeout: 8,   // s parado para encerrar a série
        invert: false,    // conta "descer e voltar" em vez de "subir e voltar"
        window: 30,       // s analisados a cada atualização
        updateMs: 200,    // a cada quantos ms recalcula (o jogo usa 100)
      }, opts);
      this.onRep = null; this.onRepUpdate = null; this.onSetEnd = null;
      this.reset();
    }

    reset() {
      this.raw = [];            // {t (s), m (|a| em m/s²)}
      this.lastUpdate = -Infinity;
      this.reps = [];           // repetições recentes (para não contar duas vezes)
      this.prevSeen = [];
      this.trace = null;        // {t: [ms], z: [m]} para o gráfico
      this.sets = []; this.current = null; this.lastSetEnd = null;
      this.totalReps = 0;
      this.lastT = 0;
    }

    push(tMs, ax, ay, az) {
      const t = tMs / 1000;
      const n = this.raw.length;
      if (n && t <= this.raw[n - 1].t) {
        if (this.raw[n - 1].t - t > 5) { this.raw = []; this.prevSeen = []; } // relógio reiniciou
        else return;
      }
      this.raw.push({ t, m: Math.hypot(ax, ay, az) * LSB_TO_MS2 });
      while (this.raw.length && t - this.raw[0].t > this.opts.window + 2) this.raw.shift();
      this.lastT = tMs;
      if (tMs - this.lastUpdate >= (this.opts.updateMs || UPDATE_MS)) { this.lastUpdate = tMs; this._update(); }
      this._checkSetEnd(tMs);
    }

    _update() {
      const raw = this.raw;
      if (raw.length < 20) return;
      const tEnd = raw[raw.length - 1].t;
      const tStart = Math.max(raw[0].t, tEnd - this.opts.window);
      const n = Math.floor((tEnd - tStart) * FS) + 1;
      if (n < FS) return;

      // grade uniforme por interpolação linear
      const tg = new Float64Array(n), x = new Float64Array(n);
      let j = 0, sum = 0;
      for (let i = 0; i < n; i++) {
        const tt = tStart + i / FS;
        while (j < raw.length - 2 && raw[j + 1].t < tt) j++;
        const a = raw[j], b = raw[Math.min(j + 1, raw.length - 1)];
        const u = b.t > a.t ? Math.min(1, Math.max(0, (tt - a.t) / (b.t - a.t))) : 0;
        tg[i] = tt; x[i] = a.m + u * (b.m - a.m); sum += x[i];
      }
      const mean = sum / n;
      for (let i = 0; i < n; i++) x[i] -= mean;

      const { v, d } = bandIntegrate(x);
      const pol = this.opts.invert ? -1 : 1;
      const z = d.map((q) => pol * q), rate = v.map((q) => pol * q);
      const spread = percentile(z, 95) - percentile(z, 5);
      const ratePeak = percentile(rate.map(Math.abs), 95);
      const minAmp = this.opts.minAmp;
      // atividade: aceleração suavizada (0,2 s). Separa movimento real do "eco" do filtro quando a carga para
      const W = Math.round(0.2 * FS), act = new Float64Array(n);
      { let acc = 0; for (let i = 0; i < n; i++) { acc += x[i]; if (i >= W) acc -= x[i - W]; act[i] = Math.abs(acc / Math.min(i + 1, W)); } }
      const actPeak = percentile(act, 95);

      // gráfico: últimos 12 s
      const n0 = Math.max(0, n - 12 * FS);
      this.trace = { t: Array.from(tg.slice(n0), (q) => q * 1000), z: Array.from(z.slice(n0)) };

      // ---- picos candidatos ----
      const L = Math.round(0.5 * FS), seen = [];
      for (let p = 1; p < n - 1; p++) {
        if (!(z[p] > z[p - 1] && z[p] >= z[p + 1])) continue;
        let isMax = true;
        for (let k = Math.max(0, p - L); k <= Math.min(n - 1, p + L); k++) if (z[k] > z[p]) { isMax = false; break; }
        if (!isMax) continue;
        let lmin = z[p], iL = p;
        for (let k = p; k >= 0 && z[k] <= z[p]; k--) if (z[k] < lmin) { lmin = z[k]; iL = k; }
        let rmin = z[p];
        for (let k = p; k < n && z[k] <= z[p]; k++) if (z[k] < rmin) rmin = z[k];
        if (z[p] - lmin < Math.max(0.3 * spread, minAmp)) continue;          // subiu o suficiente
        if (z[p] - rmin < Math.max(0.12 * spread, 0.6 * minAmp)) continue;   // já começou a voltar
        let rMax = 0;
        for (let k = iL; k <= p; k++) rMax = Math.max(rMax, rate[k]);
        if (rMax < 0.35 * ratePeak) continue;                                 // movimento de verdade, não deriva
        // perto do pico tem que haver aceleração real (frear no alto / começar a descer).
        // O "eco" do filtro depois que a carga para acontece com tudo parado.
        let aMax = 0;
        for (let k = Math.max(0, p - Math.round(0.3 * FS)); k <= Math.min(n - 1, p + FS); k++) aMax = Math.max(aMax, act[k]);
        if (aMax < Math.max(0.25 * actPeak, 0.12)) continue;                 // e não só ruído (m/s²)
        const tp = tg[p];
        if (tEnd - tp > 6) continue;                                          // só picos recentes viram repetição nova
        seen.push(tp);
        if (tStart > raw[0].t + 0.01 && tp < tStart + 1) continue;           // borda esquerda da janela
        if (tEnd - tp < CONFIRM_S) continue;

        // é uma repetição já contada?
        let same = null;
        for (const r of this.reps) {
          const c = r.peakT / 1000;
          if (Math.abs(c - tp) > 4) continue;
          if (Math.abs(c - tp) < 0.45) { same = r; break; }
          const ic = Math.round((c - tStart) * FS);
          if (ic < 0 || ic >= n) continue;
          let mn = Infinity;
          for (let k = Math.min(ic, p); k <= Math.max(ic, p); k++) mn = Math.min(mn, z[k]);
          if (Math.min(z[p], z[ic]) - mn < 0.3 * spread) { same = r; break; }
        }
        if (same) { if (!same.final) same.peakT = tp * 1000; continue; }
        if (!this.prevSeen.some((q) => Math.abs(q - tp) < 0.2)) continue;   // precisa aparecer 2 vezes
        this._addRep(tp * 1000, z[p] - lmin);
      }
      this.prevSeen = seen;

      // ---- tempos de subida e descida (pelo deslocamento) ----
      // subida = do fim da pausa embaixo até chegar no alto; descida = do alto até parar embaixo.
      // As pausas ficam de fora: corta 4% da amplitude em cada ponta.
      const F = PHASE_EDGE;
      const runs = phases(rate);
      for (const r of this.reps) {
        if (r.final) continue;
        const tp = r.peakT / 1000;
        if (tp < tStart + 0.5) { r.final = true; continue; }
        let p = Math.min(n - 1, Math.max(0, Math.round((tp - tStart) * FS)));
        for (let k = Math.max(0, p - 15); k <= Math.min(n - 1, p + 15); k++) if (z[k] > z[p]) p = k;
        // subida
        let iL = p;
        for (let k = p; k >= 0 && k > p - 4 * FS && z[k] <= z[p]; k--) if (z[k] < z[iL]) iL = k;
        const rise = z[p] - z[iL];
        let a = iL, b = p;
        for (let k = iL; k <= p; k++) if (z[k] <= z[iL] + F * rise) a = k;
        for (let k = p; k >= a; k--) if (z[k] >= z[p] - F * rise) b = k;
        r.up = (b - a) / FS; r.start = tg[a] * 1000;
        const set = r.set;
        if (set.reps[0] === r) {
          set.start = r.start;
          if (set.restBefore !== null) set.restBefore = Math.max(0, (r.start - set.prevEnd) / 1000);
        }
        // descida: acompanha até o ponto mais baixo antes da próxima subida
        let iR = p, stopped = false;
        for (let k = p; k < n && k < p + 4 * FS; k++) {
          if (z[k] < z[iR]) iR = k;
          if (z[k] > z[iR] + 0.4 * rise) { stopped = true; break; }
        }
        const fall = z[p] - z[iR];
        if (fall < 0.5 * rise) continue;
        let c = p, e = iR;
        for (let k = p; k <= iR; k++) if (z[k] >= z[p] - F * fall) c = k; else break;
        for (let k = iR; k >= c; k--) if (z[k] <= z[iR] + F * fall) e = k;
        // na descida, o trecho de velocidade negativa mede melhor (o filtro achata o fim lento)
        const run = runs.find((q) => q.s < 0 && Math.abs(tg[q.a] - tp) < 0.8 && tg[q.b] > tp - 0.2);
        if (run) { c = run.a; e = run.b; }
        r.down = (e - c) / FS;
        if (stopped || tEnd - tg[iR] > 1.5) {
          r.end = tg[e] * 1000; r.final = true;
          if (this.onRepUpdate) this.onRepUpdate(r, r.set);
        }
        r.set.end = Math.max(r.set.end, r.end || r.peakT);
      }
    }

    _addRep(peakMs, amp) {
      if (!this.current) {
        const start = peakMs - 1000;
        this.current = {
          n: this.sets.length + 1, reps: [], start, end: peakMs, prevEnd: this.lastSetEnd,
          restBefore: this.lastSetEnd === null ? null : Math.max(0, (start - this.lastSetEnd) / 1000),
        };
        this.sets.push(this.current);
      }
      const rep = { n: this.current.reps.length + 1, start: peakMs - 1000, peakT: peakMs, end: null, up: null, down: null, amp, set: this.current, final: false };
      this.current.reps.push(rep);
      this.reps.push(rep);
      if (this.reps.length > 100) this.reps.shift();
      this.totalReps++;
      if (this.onRep) this.onRep(rep, this.current);
      return rep;
    }

    _checkSetEnd(tMs) {
      const cur = this.current;
      if (!cur) return;
      const last = cur.reps[cur.reps.length - 1];
      if ((tMs - last.peakT) / 1000 < this.opts.restTimeout) return;
      for (const r of cur.reps) if (!r.end) r.end = r.down != null ? r.peakT + r.down * 1000 : r.peakT;
      cur.end = last.end;
      this.lastSetEnd = cur.end;
      this.current = null;
      if (this.onSetEnd) this.onSetEnd(cur);
    }

    restNow(tMs) {
      if (this.current || this.lastSetEnd === null) return null;
      return (tMs - this.lastSetEnd) / 1000;
    }
  }

  // ---------- Altura em tempo real (para o jogo) ----------
  // Integra |a| - g duas vezes, sem atraso. A cada parada (aceleração quase zero por
  // 0,3 s e velocidade baixa) zera a velocidade e reaprende a gravidade; se a parada
  // é embaixo (pilha encostada), zera também a altura. É o que os medidores de
  // velocidade de barra (VBT) fazem com uma IMU.
  class LiveHeight {
    constructor(opts = {}) { this.bottomZone = opts.bottomZone || 0.08; this.reset(); }
    reset() { this.g = null; this.v = 0; this.p = 0; this.lastT = null; this.win = []; this.med = []; this.still = false; }
    push(tMs, ax, ay, az) {
      const m = Math.hypot(ax, ay, az) * LSB_TO_MS2;
      if (this.lastT === null || tMs - this.lastT > 1000 || tMs < this.lastT) { this.lastT = tMs; if (this.g === null) { this.g = m; this.gN = 1; } return this.p; }
      if (this.gN < 50) { this.gN++; this.g += (m - this.g) / this.gN; this.lastT = tMs; return this.p; } // 1º segundo: média = gravidade
      let dt = (tMs - this.lastT) / 1000; this.lastT = tMs;
      if (!(dt > 0)) return this.p;
      const a = m - this.g;
      // tranco forte enquanto descia = a pilha bateu embaixo: zera e ignora a vibração
      if (Math.abs(a) > 4 && this.v < 0.05 && this.p < 4 * this.bottomZone) this.landedUntil = tMs + 150;
      if (tMs < (this.landedUntil || 0)) { this.v = 0; this.aPrev = 0; this.p *= Math.exp(-dt / 0.05); this.win = []; return this.p; }
      this.win.push({ t: tMs, a: Math.abs(a) });
      while (this.win.length && this.win[0].t < tMs - 200) this.win.shift();
      let mx = 0; for (const q of this.win) mx = Math.max(mx, q.a);
      const aPrev = this.aPrev === undefined ? a : this.aPrev; this.aPrev = a;
      const vPrev = this.v;
      this.v += (a + aPrev) / 2 * dt;                                   // trapézio
      const quiet = this.win.length >= 4 && mx < 0.2;
      this.quietFor = quiet ? (this.quietFor || 0) + dt : 0;
      // parado = sem aceleração e velocidade baixa, ou sem aceleração por 1,5 s
      this.still = quiet && (Math.abs(this.v) < 0.07 || this.quietFor > 1.5);
      this.stillFor = this.still ? (this.stillFor || 0) + dt : 0;
      if (this.still) {
        this.v = 0;
        // parado por mais de 2 s: na máquina, a carga descansa embaixo -> altura volta a 0
        if (this.stillFor > 2) this.p *= Math.exp(-dt / 0.3);
        if (this.stillFor > 0.5) this.g += (m - this.g) * Math.min(1, dt / 1.5); // reaprende a gravidade parado
        if (this.p < this.bottomZone) this.p *= Math.exp(-dt / 0.12); // parado embaixo -> altura 0
      }
      this.v -= this.v * dt / 30;
      this.p += (this.v + vPrev) / 2 * dt;
      this.p -= this.p * dt / 60;
      // limites físicos: se algo absurdo acontecer (tranco, leitura perdida), não trava
      this.v = Math.max(-3, Math.min(3, this.v));
      this.p = Math.max(-0.5, Math.min(1.5, this.p));
      return this.p;
    }
  }

  // ---------- Gerador de dados simulados (para testar sem a placa) ----------
  class Simulator {
    constructor(seed = 1, opts = {}) {
      this.t = 0; this.dt = 20; this.seed = seed; this.ring = 0;
      this.tilt = opts.tilt || 0;      // rad: o aparelho gira junto com o movimento (como na mão)
      this.jitter = opts.jitter || 0;  // ms: intervalos irregulares (como no celular)
      this.plan = []; this.truth = [];
      const g = [0.25, -0.15, 0.95], n = Math.hypot(...g);
      this.gdir = g.map((x) => x / n);
      this._buildPlan();
    }
    _rand() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed - 1) / 2147483646; }
    _gauss() { return Math.sqrt(-2 * Math.log(this._rand() + 1e-12)) * Math.cos(2 * Math.PI * this._rand()); }
    _buildPlan() {
      let t = 3;
      for (let s = 0; s < 3; s++) {
        const reps = 8 + Math.floor(this._rand() * 5);
        const amp = 0.22 + this._rand() * 0.15;
        for (let r = 0; r < reps; r++) {
          const fatigue = r / reps;
          const up = 0.9 + this._rand() * 0.3 + fatigue * 0.6;
          const top = 0.15 + this._rand() * 0.2;
          const down = 1.6 + this._rand() * 0.6;
          const bottom = 0.3 + this._rand() * 0.3;
          this.plan.push({ t0: t, up, top, down, bottom, amp });
          this.truth.push({ set: s + 1, rep: r + 1, up, down, t0: t });
          t += up + top + down + bottom;
        }
        t += 15 + this._rand() * 5;
      }
      this.endT = t;
    }
    _pos(t) {
      const ease = (x) => 0.5 - 0.5 * Math.cos(Math.PI * x);
      for (const r of this.plan) {
        const e = t - r.t0;
        if (e < 0) return 0;
        if (e >= r.up + r.top + r.down + r.bottom) continue;
        if (e < r.up) return r.amp * ease(e / r.up);
        if (e < r.up + r.top) return r.amp;
        if (e < r.up + r.top + r.down) return r.amp * (1 - ease((e - r.up - r.top) / r.down));
        return 0;
      }
      return 0;
    }
    next() {
      this.t += this.dt + (this.jitter ? (this._rand() - 0.5) * 2 * this.jitter : 0);
      const s = this.t / 1000, h = 0.01;
      let acc = (this._pos(s + h) - 2 * this._pos(s) + this._pos(s - h)) / (h * h);
      // batida das placas: vibração rápida com média zero (a carga já tinha parado)
      if (this._pos(s - 0.02) > 0.002 && this._pos(s) <= 0.002) this.ring = 5;
      if (this.ring > 0) { acc += [0, -4, 8, -16, 24, -12][this.ring]; this.ring--; }
      // vetor medido = gravidade + aceleração vertical, girado pela inclinação do aparelho
      const gTotal = 1 + acc / G;
      const ang = this.tilt * this._pos(s) / 0.3;
      const c = Math.cos(ang), sn = Math.sin(ang), gd = this.gdir;
      const dir = [gd[0] * c - gd[2] * sn, gd[1], gd[0] * sn + gd[2] * c];
      const out = dir.map((q) => Math.round((q * gTotal + 0.006 * this._gauss()) * 8192));
      return { t: this.t, ax: out[0], ay: out[1], az: out[2], truePos: this._pos(s) };
    }
  }

  const api = { RepProcessor, Simulator, LiveHeight };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
