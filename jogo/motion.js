/*
  RepSensor — altura da pilha de pesos a partir do acelerômetro (roda no próprio celular-sensor).

  Como funciona:
  1. Calibração: com o celular parado, aprende a direção da gravidade, o valor dela e o ruído do sensor.
  2. Aceleração vertical = leitura projetada na direção da gravidade (não depende de como o celular foi preso).
     Se o aparelho fornece a gravidade separada (fusão com o giroscópio), usa essa direção a cada leitura.
  3. Integra duas vezes (aceleração -> velocidade -> altura) para mover o bonequinho sem atraso.
  4. Toda vez que a pilha para, a velocidade tem que ser zero. O que sobrou de velocidade é erro do sensor:
     o trecho inteiro é refeito descontando esse erro (e, se a pilha voltou para baixo, também a altura final = 0).
     É a técnica dos medidores de velocidade de barra (VBT). Essa correção dá a amplitude da repetição.
  5. Parado embaixo = altura 0.

  Uso: const tr = new VertTracker({ onRep: (r) => ... });
       tr.push(tMs, ax, ay, az, lin)   // m/s², com gravidade; lin = [x,y,z] sem gravidade (opcional)
       tr.p (m), tr.v (m/s), tr.ready, tr.still, tr.reps
*/
(function (root) {
  'use strict';
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => Math.hypot(a[0], a[1], a[2]);
  const ok3 = (a) => a && isFinite(a[0]) && isFinite(a[1]) && isFinite(a[2]) && a[0] !== null;

  class VertTracker {
    constructor(o = {}) {
      this.bottomZone = o.bottomZone || 0.03;  // m: abaixo disso e parado = embaixo
      this.minAmp = o.minAmp || 0.03;          // m: menor movimento que conta como repetição
      this.onRep = o.onRep || null;
      this.useFusion = o.useFusion !== false;
      this.setSens(o.sens || 4);
      this.reset();
    }
    // Sensibilidade 1..5 (padrão 4): 1 = só movimentos grandes, mais tolerante a tremida; 5 = conta a partir de ~1 cm
    setSens(s) {
      s = Math.max(1, Math.min(5, Math.round(s)));
      this.sens = s;
      const i = s - 1;
      this.kSd = [2.2, 1.9, 1.7, 1.55, 1.35][i];       // tremida aceita como "parado" (x ruído do sensor)
      this.kMean = [5, 4.5, 4, 3.5, 3][i];            // aceleração média aceita como "parado"
      this.vStill = [0.08, 0.07, 0.06, 0.05, 0.04][i]; // m/s: velocidade que pode ser zerada na parada
      this.minAmp = [0.06, 0.045, 0.03, 0.02, 0.012][i];
    }
    reset() {
      this.ready = false; this.cal = []; this.calT0 = null; this.calMsg = 'Deixe o celular parado…';
      this.up = [0, 0, 1]; this.g = 9.80665; this.sigma = 0.02; this.qThr = 0.1; this.fusion = false;
      this.p = 0; this.v = 0; this.a = 0; this.aPrev = 0; this.lastT = null;
      this.win = []; this.still = true; this.stillFor = 0; this.quietFor = 0;
      this.seg = null; this.rep = null; this.reps = []; this.landedUntil = 0; this.n = 0;
      this.off = 0; this.y = 0; this.sigma0 = 0.02;
    }
    zero() { this.p = 0; this.v = 0; this.off = 0; this.y = 0; }

    // ---------- calibração ----------
    _calibrate(t, A) {
      if (this.calT0 === null) this.calT0 = t;
      this.cal.push({ t, A });
      while (this.cal.length && this.cal[0].t < t - 800) this.cal.shift();
      const span = this.cal.length > 1 ? this.cal[this.cal.length - 1].t - this.cal[0].t : 0;
      if (span < 700 || this.cal.length < 20) return;
      const m = [0, 0, 0];
      for (const c of this.cal) for (let k = 0; k < 3; k++) m[k] += c.A[k] / this.cal.length;
      const u = m.map((x) => x / norm(m));
      let s = 0, mean = 0;
      for (const c of this.cal) mean += dot(c.A, u) / this.cal.length;
      for (const c of this.cal) s += (dot(c.A, u) - mean) ** 2 / this.cal.length;
      const sd = Math.sqrt(s);
      const waited = t - this.calT0;
      if (sd < 0.08 || waited > 5000) {
        this.up = u; this.g = mean; this.sigma = this.sigma0 = Math.max(0.005, Math.min(0.08, sd));
        // parado = aceleração abaixo deste limite (acima do ruído medido do sensor)
        this.qThr = Math.max(0.06, Math.min(0.25, 5 * this.sigma));
        this.ready = true; this.lastT = t; this.aPrev = 0;
        this.calMsg = waited > 5000 ? 'Calibrado com o celular mexendo: a precisão pode cair' : 'Calibrado';
      } else this.calMsg = 'Deixe o celular parado… (está mexendo)';
    }

    // ---------- leitura nova ----------
    push(t, ax, ay, az, lin) {
      const A = [ax, ay, az];
      if (!ok3(A)) return this.p;
      this.n++;
      if (!this.ready) { this._calibrate(t, A); return this.p; }
      let up = this.up;
      this.fusion = false;
      if (this.useFusion && ok3(lin)) {
        const gv = [ax - lin[0], ay - lin[1], az - lin[2]], n = norm(gv);
        if (n > 7 && n < 12.5) { up = gv.map((x) => x / n); this.fusion = true; }
      }
      const a = dot(A, up) - this.g;
      let dt = (t - this.lastT) / 1000; this.lastT = t;
      if (!(dt > 0)) return this.p;
      if (dt > 0.5) { this.v = 0; this.aPrev = 0; this.seg = null; return this.p; } // leitura perdida
      this.a = a;

      // batida das placas embaixo: zera e ignora a vibração
      const repPeak = this.rep ? this.rep.peak : 0;
      if (Math.abs(a) > 4 && this.v < 0.15 && this.p < Math.max(3 * this.bottomZone, 0.35 * repPeak)) {
        if (this.seg) this._finish(t, 'land');
        this.landedUntil = t + 150;
      }
      if (t < this.landedUntil) {
        this.v = 0; this.aPrev = 0; this.win = []; this.p *= Math.exp(-dt / 0.04); this.off *= Math.exp(-dt / 0.25); this.y = this.p - this.off;
        this.still = true; this._repTrack(t); return this.p;
      }

      // parado = média da aceleração ~0 e tremida do tamanho do ruído do sensor (medido na calibração)
      this.win.push({ t, a });
      while (this.win.length && this.win[0].t < t - 250) this.win.shift();
      const nW = this.win.length;
      let mean = 0, sd = 0, mx = 0;
      for (const q of this.win) { mean += q.a / nW; mx = Math.max(mx, Math.abs(q.a)); }
      for (const q of this.win) sd += (q.a - mean) ** 2 / nW;
      sd = Math.sqrt(sd);
      const quiet = nW >= 5 && t - this.win[0].t > 180 &&
        Math.abs(mean) < Math.max(0.025, this.kMean * this.sigma / Math.sqrt(nW)) &&
        sd < this.kSd * this.sigma + 0.01 && mx < this.qThr * this.kSd * 0.85;
      this.quiet = quiet;
      this.quietFor = quiet ? this.quietFor + dt : 0;

      const vPrev = this.v;
      this.v += (a + this.aPrev) / 2 * dt; this.aPrev = a;
      this.still = quiet && (Math.abs(this.v) < this.vStill || this.quietFor > 2.5);

      if (!this.still) {
        if (!this.seg) this.seg = { t0: t - dt * 1000, p0: this.p, s: [] };
        this.seg.s.push([dt, a, t]);
        // sem aceleração mas com velocidade: num celular é quase sempre deriva -> perde aos poucos
        if (quiet) this.v *= Math.exp(-dt / 1.5);
        this.p += (this.v + vPrev) / 2 * dt;
        // a carga não desce abaixo do ponto onde descansa
        this.stillFor = 0;
      } else {
        if (this.seg) this._finish(t, 'still');
        this.v = 0; this.stillFor += dt;
        if (this.stillFor > 0.3) {                      // parado: reaprende gravidade e direção
          this.g += (dot(A, up) - this.g) * Math.min(1, dt / 1.0);
          // ruído atual do sensor (muda se o celular está na mão ou com a máquina vibrando)
          this.sigma += (Math.max(0.005, Math.min(0.12, sd)) - this.sigma) * Math.min(1, dt / 4);
          this.sigma = Math.max(this.sigma, 0.7 * this.sigma0);
          if (!this.fusion) {
            const u = A.map((x) => x / norm(A));
            const k = Math.min(1, dt / 1.0);
            this.up = this.up.map((x, i) => x + (u[i] - x) * k);
            const n = norm(this.up); this.up = this.up.map((x) => x / n);
          }
        }
        if (this.p < this.bottomZone) this.p *= Math.exp(-dt / 0.15);  // parado embaixo -> 0
        if (this.stillFor > 3) this.p *= Math.exp(-dt / 0.5);         // descansando muito tempo -> embaixo
        // parado bem abaixo da última repetição = voltou para baixo (o erro que sobrou é deriva)
        const lastAmp = this.reps.length ? this.reps[this.reps.length - 1].amp : 0.1;
        if (this.stillFor > 0.6 && !this.rep && this.p < 0.35 * lastAmp) this.p *= Math.exp(-dt / 0.3);
      }
      // fora do possível (deriva disparou): para de integrar e deixa voltar
      if (this.p > 1.2) { this.v = 0; this.aPrev = 0; this.seg = null; this.rep = null; }
      this.p = Math.max(-0.3, Math.min(1.2, this.p));
      // altura para mostrar: as correções entram aos poucos (sem pulo do bonequinho)
      this.off *= Math.exp(-dt / 0.25);
      this.y = this.p - this.off;
      this._repTrack(t);
      return this.p;
    }

    // ---------- correção do trecho quando a pilha para ----------
    // Refaz a integração do trecho com a = medido - c0 - c1·t, escolhendo c0/c1 para cumprir as condições:
    // 'still': velocidade final 0 (e altura final = inicial se a pilha voltou para onde estava)
    // 'land' : a pilha bateu embaixo -> altura final 0
    _finish(tEnd, kind) {
      const sg = this.seg; this.seg = null;
      if (!sg || sg.s.length < 3) return;
      const run = (c0, c1, keep) => {
        let v = 0, p = 0, tt = 0, aP = null; const tr = keep ? [] : null; let pk = 0;
        for (const [dt, a, t] of sg.s) {
          const ac = a - c0 - c1 * tt; tt += dt;
          const vP = v; v += ((aP === null ? ac : aP) + ac) / 2 * dt; aP = ac;
          p += (v + vP) / 2 * dt; if (p > pk) pk = p;
          if (keep) tr.push([t, sg.p0 + p]);
        }
        return { v, p, tr, pk, T: tt };
      };
      // v e p finais variam em linha reta com c0 e c1
      const base = run(0, 0), one = run(1, 0), lin = run(0, 1);
      const v1 = one.v - base.v, p1 = one.p - base.p, vL = lin.v - base.v, pL = lin.p - base.p;
      let c0 = 0, c1 = 0;
      if (kind === 'land') {
        c0 = p1 ? (-sg.p0 - base.p) / p1 : 0;                    // terminar em 0
      } else {
        c0 = v1 ? -base.v / v1 : 0;                              // velocidade final 0
        const r1 = run(c0, 0);
        const returned = r1.pk >= this.minAmp && Math.abs(r1.p) < 0.3 * r1.pk;
        const det = v1 * pL - vL * p1;
        if (returned && Math.abs(det) > 1e-12) {                 // voltou ao ponto de partida: altura final = inicial
          const k0 = (-base.v * pL + vL * base.p) / det, k1 = (-v1 * base.p + base.v * p1) / det;
          const r2 = run(k0, k1);
          // só aceita se a correção for pequena perto do movimento (senão a hipótese estava errada)
          if (Math.abs(r2.pk - r1.pk) < Math.max(0.03, 0.25 * r1.pk)) { c0 = k0; c1 = k1; }
        }
      }
      // correção grande demais = não era parada de verdade (movimento lento e constante): não mexe no passado
      if (Math.abs(c0) > 0.04 && kind !== 'land') { c0 = 0; c1 = 0; }
      const fin = run(c0, c1, true);
      const pOld = this.p;
      this.p = Math.max(-0.3, Math.min(1.5, sg.p0 + fin.p));
      this.off += this.p - pOld;
      // o erro que sobrou no trecho é viés do sensor: usa parte dele nas próximas leituras
      if (kind === 'still' && fin.T > 0.6 && Math.abs(c0) < 0.04) this.g += 0.3 * (c0 + c1 * fin.T / 2);
      this.v = 0;
      if (this.rep) for (const q of fin.tr) this.rep.tr.push(q);
      this.lastCorrection = { kind, T: fin.T, c0, c1, dp: fin.p - base.p };
    }

    // ---------- repetições ----------
    _repTrack(t) {
      const bottom = Math.max(this.bottomZone, this.rep ? 0.4 * this.rep.peak : 0);
      if (!this.rep) {
        if (this.seg && this.seg.p0 < this.bottomZone * 2) this.rep = { t0: this.seg.t0, tr: [[this.seg.t0, this.seg.p0]], peak: 0 };
        return;
      }
      if (this.seg) { this.rep.peak = Math.max(this.rep.peak, this.p); return; }
      // parado: guarda o ponto e vê se terminou embaixo
      this.rep.tr.push([t, this.p]);
      let pk = 0; for (const q of this.rep.tr) pk = Math.max(pk, q[1]);
      this.rep.peak = pk;
      if (this.still && this.p < bottom) {
        const r = this.rep; this.rep = null;
        if (pk >= this.minAmp) this._emit(r, pk);
      }
      if (this.rep && t - this.rep.t0 > 30000) this.rep = null;   // nunca voltou: descarta
    }
    _emit(r, pk) {
      const tr = r.tr, hi = 0.97 * pk, lo = 0.03 * pk;
      let iPk = 0; for (let i = 0; i < tr.length; i++) if (tr[i][1] > tr[iPk][1]) iPk = i;
      let iB = iPk; while (iB > 0 && tr[iB - 1][1] >= hi) iB--;          // chegou no alto
      let iC = iPk; while (iC < tr.length - 1 && tr[iC + 1][1] >= hi) iC++; // saiu do alto
      let iA = iB; while (iA > 0 && tr[iA - 1][1] > lo) iA--;            // saiu de baixo
      let iD = iC; while (iD < tr.length - 1 && tr[iD][1] > lo) iD++;    // chegou embaixo
      // os limites de 3% e 97% cortam as pontas da curva (≈ 22% do tempo num movimento suave): compensa
      const K = 0.78, up = (tr[iB][0] - tr[iA][0]) / 1000 / K, down = (tr[iD][0] - tr[iC][0]) / 1000 / K;
      const total = (tr[iD][0] - tr[iA][0]) / 1000;
      const rep = { n: this.reps.length + 1, amp: pk, t: tr[iD][0], up, down, top: Math.max(0, total - up - down) };
      this.reps.push(rep);
      if (this.onRep) this.onRep(rep);
    }
  }

  const api = { VertTracker };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
