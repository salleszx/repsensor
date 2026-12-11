/*
  Partes em comum das 3 telas do jogo RepSensor:
    index.html    -> tela presa na máquina (mostra o PIN e o jogo)
    personal.html -> celular do personal (digita o PIN e define séries/repetições)
    sensor.html   -> celular que faz o papel do sensor, preso na pilha de pesos

  A conexão entre os aparelhos é direta pelo navegador (WebRTC), com a biblioteca
  PeerJS (github.com/peers/peerjs) e o servidor público gratuito dela só para
  "apresentar" um aparelho ao outro. O padrão de "a tela mostra um código e os
  celulares entram com ele" segue o projeto localJoy (github.com/ananthakrishnanbl/localJoy).

  Para testar com um servidor PeerJS próprio: adicione ?peer=host:porta na URL.
*/
const RS = (() => {
  const PREFIX = 'repsensor-v1-';
  const params = new URLSearchParams(location.search);

  function peerOptions() {
    const p = params.get('peer');
    const base = { debug: 0, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] } };
    if (!p) return base;
    const [host, port] = p.split(':');
    return Object.assign(base, { host, port: +port || 9000, path: '/', secure: location.protocol === 'https:' && host !== 'localhost' });
  }

  const ids = {
    machine: (code) => PREFIX + 'maq-' + code,   // fixo: o sensor se liga nele uma vez
    pin: (pin) => PREFIX + 'pin-' + pin,         // muda a cada aluno: o personal entra com ele
  };

  function randomDigits(n) {
    let s = '';
    for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 10);
    return s[0] === '0' ? '1' + s.slice(1) : s;
  }

  // Curva de referência de uma repetição: 0 = embaixo, 1 = no alto.
  // espera embaixo -> subida -> pausa no alto -> descida
  function guideCycle(cfg) {
    return { bottom: 0.6, up: cfg.up, top: 0.4, down: cfg.down, get T() { return this.bottom + this.up + this.top + this.down; } };
  }
  function guideAt(tRel, cfg) {
    const c = guideCycle(cfg), T = c.T;
    if (tRel < 0) return { g: 0, rep: 0, phase: 'prep' };
    const rep = Math.floor(tRel / T), e = tRel - rep * T;
    const ease = (x) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)));
    let g = 0, phase = 'bottom';
    if (e < c.bottom) { g = 0; phase = 'bottom'; }
    else if (e < c.bottom + c.up) { g = ease((e - c.bottom) / c.up); phase = 'up'; }
    else if (e < c.bottom + c.up + c.top) { g = 1; phase = 'top'; }
    else { g = 1 - ease((e - c.bottom - c.up - c.top) / c.down); phase = 'down'; }
    return { g, rep, phase };
  }

  function starsFor(frac) { return frac >= 0.75 ? 3 : frac >= 0.5 ? 2 : 1; }

  const DEFAULT_CFG = { aluno: '', series: 3, reps: 8, rest: 30, up: 1.5, down: 2.5, amp: 30 };

  async function keepAwake() {
    try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch (e) {}
  }

  return { PREFIX, params, peerOptions, ids, randomDigits, guideCycle, guideAt, starsFor, DEFAULT_CFG, keepAwake };
})();
