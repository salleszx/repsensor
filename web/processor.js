/*
  Processamento do sinal e contagem de repetições.
  Entrada: amostras brutas do MPU-6050 (contagens) com tempo em ms.
  Saída: deslocamento estimado, velocidade, repetições e séries.

  Ideia:
   1. Estima a direção da gravidade com um filtro lento (a média do
      acelerômetro ao longo do tempo é a gravidade).
   2. Projeta a aceleração nessa direção e tira 1 g -> aceleração vertical.
   3. Integra duas vezes com "vazamento" (passa-alta) -> velocidade e um
      deslocamento aproximado, sem deriva. Não é em centímetros exatos,
      mas tem o formato do movimento: sobe na subida, desce na descida.
   4. Detecta picos e vales com histerese adaptativa -> 1 repetição por pico.
   5. Tempo de subida = tempo com velocidade positiva entre vale e pico;
      tempo de descida = tempo com velocidade negativa entre pico e o vale seguinte.
*/
(function (root) {
  const G = 9.80665;
  const ACC_LSB = 8192; // ±4 g

  class RepProcessor {
    constructor(opts = {}) {
      this.opts = Object.assign({
        minAmp: 0.02,        // amplitude mínima (unidade do deslocamento estimado)
        restTimeout: 8,      // s sem repetição para encerrar a série
        invert: false,       // inverte o que é "subida"
        tauGravity: 3.0,     // s
        tauVel: 2.0,         // s (vazamento da velocidade quando não há pausa)
        stillAcc: 0,       // m/s²: abaixo disso por ~0,16 s = parado (zera a velocidade)
        tauPos: 1.5,         // s
      }, opts);
      this.onRep = null;       // (rep, set) => void
      this.onRepUpdate = null; // (rep, set) => void  (quando a descida é medida)
      this.onSetEnd = null;    // (set) => void
      this.reset();
    }

    reset() {
      this.gvec = null; this.gmag = 1;
      this.v = 0; this.p = 0; this.lastT = null; this.recentA = []; this.medBuf = [];
      this.hist = [];           // {t, p, v}
      this.state = 'down';
      this.minV = Infinity; this.minT = 0;
      this.maxV = -Infinity; this.maxT = 0;
      this.valley = null;       // {t, p}
      this.pendingRep = null;   // repetição esperando a descida
      this.ampEma = 0; this.vEma = 0;
      this.sets = [];
      this.current = null;      // série em andamento
      this.lastSetEnd = null;
      this.totalReps = 0;
    }

    // ax..az em contagens brutas; t em ms
    push(t, ax, ay, az) {
      const a = [ax / ACC_LSB, ay / ACC_LSB, az / ACC_LSB];
      if (this.lastT === null) {
        this.lastT = t;
        this.gvec = a.slice();
        this.gmag = Math.hypot(a[0], a[1], a[2]) || 1;
        return this._sample(t);
      }
      let dt = (t - this.lastT) / 1000;
      this.lastT = t;
      if (!(dt > 0) || dt > 0.5) dt = 0.02; // pacote perdido ou relógio reiniciado

      const kg = dt / this.opts.tauGravity;
      for (let i = 0; i < 3; i++) this.gvec[i] += (a[i] - this.gvec[i]) * kg;
      const gn = Math.hypot(this.gvec[0], this.gvec[1], this.gvec[2]) || 1;
      const proj = (a[0] * this.gvec[0] + a[1] * this.gvec[1] + a[2] * this.gvec[2]) / gn;
      this.gmag += (proj - this.gmag) * kg;
      let avRaw = (proj - this.gmag) * G; // m/s², positivo = acelerando para cima
      if (this.opts.invert) avRaw = -avRaw;
      // Mediana de 5 amostras: remove as batidas das placas e trancos curtos
      this.medBuf.push(avRaw);
      if (this.medBuf.length > 5) this.medBuf.shift();
      const av = this.medBuf.slice().sort((x, y) => x - y)[this.medBuf.length >> 1];
      this.av = av;

      // Detector de parada (ZUPT): se a aceleração ficou quase zero por 8 amostras,
      // a carga está parada -> velocidade = 0. Isso evita deriva e "rebote" do filtro.
      this.recentA.push(Math.abs(av));
      if (this.recentA.length > 8) this.recentA.shift();
      const still = this.opts.stillAcc > 0 && this.recentA.length === 8 && Math.max(...this.recentA) < this.opts.stillAcc;
      this.v = still ? 0 : this.v + (av - this.v / this.opts.tauVel) * dt;
      this.p += (this.v - this.p / this.opts.tauPos) * dt;
      return this._sample(t);
    }

    _sample(t) {
      const s = { t, p: this.p, v: this.v };
      this.hist.push(s);
      while (this.hist.length && t - this.hist[0].t > 30000) this.hist.shift();
      const ev = this._detect(t);
      this._checkSetEnd(t);
      return Object.assign(s, ev || {});
    }

    _vth() { return Math.max(0.02, 0.15 * this.vEma); }

    _phaseTime(t0, t1, sign) {
      if (this.opts.phaseMode === 'ext') return (t1 - t0) / 1000;
      const vth = this._vth();
      let sum = 0, prev = null;
      for (const s of this.hist) {
        if (s.t < t0) { prev = s; continue; }
        if (s.t > t1) break;
        if (prev && sign * s.v > vth) sum += s.t - prev.t;
        prev = s;
      }
      return sum / 1000;
    }

    _peakVel(t0, t1, sign) {
      let m = 0;
      for (const s of this.hist) if (s.t >= t0 && s.t <= t1) m = Math.max(m, sign * s.v);
      return m;
    }

    _detect(t) {
      const p = this.p;
      const h = Math.max(this.opts.minAmp, 0.3 * this.ampEma);
      if (this.state === 'down') {
        if (p < this.minV || t - this.minT > 4000) { this.minV = p; this.minT = t; }
        if (p > this.minV + h) {
          this.state = 'up';
          this.valley = { t: this.minT, p: this.minV };
          this._finishPending(this.minT);
          this.maxV = p; this.maxT = t;
          return { valley: this.valley };
        }
      } else {
        if (p > this.maxV) { this.maxV = p; this.maxT = t; }
        if (t - this.maxT > 3000) {
          // subiu devagar e parou (deriva do filtro, não é repetição): recomeça
          this.state = 'down'; this.valley = null;
          this.minV = p; this.minT = t;
          return null;
        }
        if (p < this.maxV - h) {
          this.state = 'down';
          const peak = { t: this.maxT, p: this.maxV };
          this.minV = p; this.minT = t;
          if (this.valley) {
            const amp = peak.p - this.valley.p;
            if (amp >= this.opts.minAmp) return { peak, rep: this._addRep(this.valley, peak, amp) };
          }
          return { peak };
        }
      }
      return null;
    }

    _addRep(valley, peak, amp) {
      this.ampEma = this.ampEma ? this.ampEma * 0.7 + amp * 0.3 : amp;
      const vmax = this._peakVel(valley.t, peak.t, 1);
      this.vEma = this.vEma ? this.vEma * 0.7 + vmax * 0.3 : vmax;

      if (!this.current) {
        this.current = {
          n: this.sets.length + 1, reps: [], start: valley.t, end: peak.t,
          restBefore: this.lastSetEnd === null ? null : (valley.t - this.lastSetEnd) / 1000,
        };
        this.sets.push(this.current);
      }
      const rep = {
        n: this.current.reps.length + 1,
        start: valley.t, peakT: peak.t, end: null,
        up: this._phaseTime(valley.t, peak.t, 1),
        down: null, amp,
      };
      this.current.reps.push(rep);
      this.current.end = peak.t;
      this.pendingRep = rep;
      this.totalReps++;
      if (this.onRep) this.onRep(rep, this.current);
      return rep;
    }

    _finishPending(tEnd) {
      const rep = this.pendingRep;
      if (!rep) return;
      rep.end = tEnd;
      rep.down = this._phaseTime(rep.peakT, tEnd, -1);
      if (this.current) this.current.end = tEnd;
      this.pendingRep = null;
      if (this.onRepUpdate) this.onRepUpdate(rep, this.current);
    }

    _checkSetEnd(t) {
      const cur = this.current;
      if (!cur) return;
      const last = cur.reps[cur.reps.length - 1];
      if ((t - last.peakT) / 1000 < this.opts.restTimeout) return;
      if (this.pendingRep) {
        // descida terminou mas não houve novo vale com histerese: usa o mínimo visto
        this._finishPending(this.state === 'down' && this.minV < Infinity ? this.minT : t);
      }
      this.lastSetEnd = cur.end;
      this.state = 'down'; this.valley = null; this.minV = this.p; this.minT = t;
      this.current = null;
      if (this.onSetEnd) this.onSetEnd(cur);
    }

    // segundos de descanso desde o fim da última série (null se em série)
    restNow(t) {
      if (this.current || this.lastSetEnd === null) return null;
      return (t - this.lastSetEnd) / 1000;
    }
  }

  // Gerador de dados simulados (para testar sem a placa)
  class Simulator {
    constructor(seed = 1) {
      this.t = 0; this.dt = 20; this.seed = seed; this.ring = 0;
      this.plan = [];
      this.truth = [];
      // gravidade inclinada no referencial do sensor (sensor preso torto)
      const g = [0.25, -0.15, 0.95], n = Math.hypot(...g);
      this.gdir = g.map((x) => x / n);
      this._buildPlan();
    }
    _rand() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed - 1) / 2147483646; }
    _gauss() { return Math.sqrt(-2 * Math.log(this._rand() + 1e-12)) * Math.cos(2 * Math.PI * this._rand()); }
    _buildPlan() {
      let t = 3; // 3 s parado no início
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
          this.truth.push({ set: s + 1, rep: r + 1, up, down });
          t += up + top + down + bottom;
        }
        t += 15 + this._rand() * 5; // descanso
      }
      this.endT = t;
    }
    _pos(t) {
      for (const r of this.plan) {
        const e = t - r.t0;
        if (e < 0) return 0;
        const T = r.up + r.top + r.down + r.bottom;
        if (e >= T) continue;
        const ease = (x) => 0.5 - 0.5 * Math.cos(Math.PI * x);
        if (e < r.up) return r.amp * ease(e / r.up);
        if (e < r.up + r.top) return r.amp;
        if (e < r.up + r.top + r.down) return r.amp * (1 - ease((e - r.up - r.top) / r.down));
        return 0;
      }
      return 0;
    }
    // devolve a próxima amostra no formato do ESP32
    next() {
      this.t += this.dt;
      const s = this.t / 1000, h = this.dt / 1000;
      let acc = (this._pos(s + h) - 2 * this._pos(s) + this._pos(s - h)) / (h * h);
      // batida das placas ao chegar embaixo
      const prevMoving = this._pos(s - h) > 0.002, nowRest = this._pos(s) <= 0.002;
      if (prevMoving && nowRest) { acc += 15; this.ring = 4; }
      else if (this.ring > 0) { acc += (this.ring % 2 ? 12 : -12) * this.ring / 4; this.ring--; }
      const gTotal = 1 + acc / G;
      const out = [];
      for (let i = 0; i < 3; i++) out.push(Math.round((this.gdir[i] * gTotal + 0.005 * this._gauss()) * ACC_LSB));
      return { t: this.t, ax: out[0], ay: out[1], az: out[2], gx: 0, gy: 0, gz: 0, truePos: this._pos(s) };
    }
  }

  const api = { RepProcessor, Simulator };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
