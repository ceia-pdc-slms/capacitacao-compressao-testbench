// Laboratório de kernels: três cenas animadas (FlashAttention, MARLIN e QServe). Cada cena é uma função
// do tempo; cada etapa toca a sua janela e mantém o quadro final.
const math = tex => katex.renderToString(tex, {output: 'htmlAndMathml'});

// FlashAttention animado: Q, K e V divididos em tiles na memória global; tiles copiados para a SRAM;
// S = Q_i K_j^T / √d calculado célula a célula; softmax online (máximo, soma, fator de correção);
// acumulação de P̃ V_j em O_i; normalização e gravação de O_i. S e P̃ nunca vão para a memória global.
// A cena é uma função pura do tempo T (s): cada etapa toca uma janela [início, fim] e mantém o quadro final.
const faCena = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs = {}, parent, text) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    if (parent) parent.append(e);
    return e;
  };
  const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  const prog = (T, [a, b]) => ease((T - a) / (b - a));
  const dentro = (T, w) => w && T >= w[0] && T < w[1];
  const lerp = (a, b, t) => a + (b - a) * t;
  const COR = { q: '#2fd1c1', k: '#9d8cf5', v: '#ffb470', s: '#8aa0b4', p: '#65dfcc', o: '#a8d65a' };

  // Geometria (viewBox 1000 × 470).
  const TW = 64, TH = 84, Y0 = 78, GAP = 8;
  const HBMX = { q: 44, k: 134, v: 224, o: 330 };
  const SLOT = { q: [482, 78], k: [572, 78], v: [662, 78], s: [770, 78], o: [482, 236] };
  const SW = 84;  // lado do tile S (4 × 4 células)

  // Linha do tempo.
  const ETAPAS = [[0, 2.4], [2.4, 6.0], [6.0, 8.28], [8.3, 14.95], [15.0, 16.45], [16.45, 20.0]];
  const QVOO = [2.4, 3.1];
  const J = [{ voo: [3.0, 3.8], varre: [4.0, 5.6], exp: [6.0, 6.8], resc: null, acc: [6.9, 7.9], desc: [7.9, 8.3] }];
  for (let j = 1; j < 4; j++) {
    const t = 8.3 + (j - 1) * 2.2;
    J.push({ voo: [t, t + 0.5], varre: [t + 0.5, t + 1.0], exp: [t + 1.0, t + 1.3],
      resc: j === 1 || j === 3 ? [t + 1.3, t + 1.6] : null, acc: [t + 1.6, t + 1.95], desc: [t + 1.95, t + 2.2] });
  }
  const NORM = [15.0, 15.6], OVOO = [15.7, 16.4];
  const RAP = [1, 2, 3].map(i => { const u = 16.5 + (i - 1) * 1.15; return { i, q: [u, u + 0.35], laco: [u + 0.35, u + 0.75], o: [u + 0.8, u + 1.1] }; });
  // Níveis ilustrativos (sem números na tela): saída parcial, máximo e soma depois de cada tile j.
  const ACC = [0.35, 0.5, 0.7, 0.8], FATOR = [1, 0.55, 1, 0.7];
  const MAX = [0.4, 0.7, 0.7, 0.88], SOMA = [0.3, 0.45, 0.6, 0.72];
  const PADRAO = [0.9, 0.4, 0.65, 0.3, 0.5, 1, 0.35, 0.6, 0.75, 0.45, 0.95, 0.25, 0.3, 0.7, 0.5, 0.85];

  function construir(container) {
    const svg = el('svg', { viewBox: '0 0 1000 470', class: 'cena cena-fa', role: 'img',
      'aria-label': 'Animação do FlashAttention: Q, K e V são divididos em tiles na memória global; cada tile é copiado para a SRAM, onde S e P são calculados e descartados; só a saída O volta para a memória global.' });
    const r = {};
    // Regiões.
    el('rect', { x: 14, y: 10, width: 410, height: 450, rx: 16, class: 'regiao hbm' }, svg);
    el('text', { x: 30, y: 36, class: 'tit-regiao hbm' }, svg, 'Memória global (HBM/GDDR)');
    el('rect', { x: 452, y: 10, width: 534, height: 450, rx: 16, class: 'regiao sram' }, svg);
    el('text', { x: 468, y: 36, class: 'tit-regiao sram' }, svg, 'SRAM (no chip)');
    el('text', { x: 408, y: 36, class: 'sub-regiao fim' }, svg, 'grande, porém lenta');
    el('text', { x: 970, y: 36, class: 'sub-regiao fim' }, svg, 'pequena, ≈ 10× mais rápida');
    // Matrizes na memória global, em 4 tiles cada.
    r.hbm = {};
    for (const m of ['q', 'k', 'v', 'o']) {
      el('text', { x: HBMX[m] + TW / 2, y: 64, class: 'letra' }, svg, m.toUpperCase());
      r.hbm[m] = [0, 1, 2, 3].map(i => el('rect', { x: HBMX[m], width: TW, height: TH, rx: 3, class: 'tile ' + m }, svg));
    }
    r.cortes = [];
    for (const m of ['q', 'k', 'v', 'o']) for (let i = 1; i < 4; i++)
      r.cortes.push(el('line', { x1: HBMX[m] - 6, x2: HBMX[m] + TW + 6, class: 'corte' }, svg));
    r.marcaQ = el('rect', { width: TW + 8, height: TH + 8, rx: 5, class: 'marca' }, svg);
    r.marcaK = el('rect', { width: TW + 8, height: TH + 8, rx: 5, class: 'marca' }, svg);
    r.marcaV = el('rect', { width: TW + 8, height: TH + 8, rx: 5, class: 'marca' }, svg);

    // Tiles na SRAM (os mesmos retângulos voam da memória global até o lugar deles).
    const rotulo = (x, y) => { const t = el('text', { x, y, class: 'letra peq' }, svg); return t; };
    r.oSlot = el('rect', { x: SLOT.o[0], y: SLOT.o[1], width: TW, height: TH, rx: 3, class: 'vazio' }, svg);
    r.oFill = el('rect', { x: SLOT.o[0], width: TW, rx: 3, fill: COR.o }, svg);
    r.rotO = rotulo(SLOT.o[0] + TW / 2, SLOT.o[1] - 10);
    r.fator = el('text', { x: SLOT.o[0] + TW + 14, y: SLOT.o[1] + 50, class: 'fator' }, svg, '× fator');
    for (const m of ['q', 'k', 'v']) {
      r[m] = el('rect', { width: TW, height: TH, rx: 3, class: 'tile ' + m }, svg);
      r['rot' + m] = rotulo(SLOT[m][0] + TW / 2, SLOT[m][1] - 10);
    }
    r.faixaQ = el('rect', { x: SLOT.q[0], width: TW, height: TH / 4, class: 'faixa' }, svg);
    r.faixaK = el('rect', { x: SLOT.k[0], width: TW, height: TH / 4, class: 'faixa' }, svg);
    // Tile S/P: 4 × 4 células.
    r.sGrupo = el('g', {}, svg);
    r.cel = PADRAO.map((_, k) => el('rect', { x: SLOT.s[0] + (k % 4) * SW / 4 + 1, y: SLOT.s[1] + Math.floor(k / 4) * SW / 4 + 1,
      width: SW / 4 - 2, height: SW / 4 - 2, rx: 2 }, r.sGrupo));
    el('rect', { x: SLOT.s[0], y: SLOT.s[1], width: SW, height: SW, rx: 3, class: 'borda-s' }, r.sGrupo);
    r.rotS = rotulo(SLOT.s[0] + SW / 2, SLOT.s[1] - 10);
    r.descartado = el('text', { x: SLOT.s[0] + SW / 2, y: SLOT.s[1] + SW + 24, class: 'descartado' }, svg, 'descartado');
    // Setas de P̃ e V_j para O_i.
    r.setas = el('g', { class: 'setas-acc' }, svg);
    el('path', { d: `M${SLOT.s[0] + SW / 2} ${SLOT.s[1] + SW + 4}C${SLOT.s[0] + SW / 2} 214 ${SLOT.o[0] + TW / 2 + 12} 196 ${SLOT.o[0] + TW / 2 + 12} ${SLOT.o[1] - 30}` }, r.setas);
    el('path', { d: `M${SLOT.v[0] + TW / 2} ${SLOT.v[1] + TH + 4}C${SLOT.v[0] + TW / 2} 200 ${SLOT.o[0] + TW / 2 - 4} 190 ${SLOT.o[0] + TW / 2 - 4} ${SLOT.o[1] - 30}` }, r.setas);
    // Máximo e soma.
    r.barras = {};
    [['máximo', 'max', 254], ['soma', 'soma', 294]].forEach(([nome, id, y]) => {
      el('text', { x: 680, y: y + 5, class: 'rot-est' }, svg, nome);
      el('rect', { x: 760, y: y - 9, width: 200, height: 16, rx: 4, class: 'trilho' }, svg);
      r.barras[id] = el('rect', { x: 760, y: y - 9, height: 16, rx: 4, class: 'barra-est' }, svg);
    });
    // Contas.
    const fo = el('foreignObject', { x: 468, y: 352, width: 506, height: 100 }, svg);
    const caixa = document.createElement('div');
    caixa.className = 'contas';
    const contas = [String.raw`S = Q_i K_j^{\top} / \sqrt{d}`, String.raw`\tilde{P} = \exp(S - \text{máximo})`,
      String.raw`O_i \leftarrow O_i \cdot \text{fator} + \tilde{P}\, V_j`, String.raw`O_i \leftarrow O_i \,/\, \text{soma}`];
    r.contas = contas.map(tex => { const d = document.createElement('div'); d.innerHTML = math(tex); caixa.append(d); return d; });
    fo.append(caixa);
    container.append(svg);
    return r;
  }

  const sub = (t, base, i) => { t.replaceChildren(); t.append(base); el('tspan', { class: 'sub', dy: 6 }, t, String(i)); };

  function desenhar(r, T) {
    // Etapa 1: matrizes aparecem, são cortadas e os tiles se separam.
    const aparece = prog(T, [0, 0.5]), corta = prog(T, [0.6, 1.6]), separa = prog(T, [1.6, 2.2]);
    const ty = i => Y0 + i * (TH + GAP * separa);
    for (const m of ['q', 'k', 'v', 'o']) r.hbm[m].forEach((t, i) => {
      t.setAttribute('y', ty(i)); t.style.opacity = aparece;
    });
    let n = 0;
    for (const m of ['q', 'k', 'v', 'o']) for (let i = 1; i < 4; i++) {
      const y = ty(i) - GAP * separa / 2;
      const c = r.cortes[n++]; c.setAttribute('y1', y); c.setAttribute('y2', y);
      c.style.opacity = corta * (1 - separa); c.style.strokeDashoffset = 90 * (1 - corta);
    }
    const pos = (m, i) => [HBMX[m], ty(i)];
    const voar = (rect, m, i, janela, destino) => {
      const p = prog(T, janela), [x0, y0] = pos(m, i);
      rect.setAttribute('x', lerp(x0, destino[0], p)); rect.setAttribute('y', lerp(y0, destino[1], p));
      rect.style.opacity = T > janela[0] ? 1 : 0;
    };
    // Bloco i de Q e bloco j de K/V correntes.
    let i = 0;
    for (const f of RAP) if (T >= f.q[0]) i = f.i;
    let j = -1;
    J.forEach((w, k) => { if (T >= w.voo[0]) j = k; });
    const rap = RAP.find(f => f.i === i && i > 0);
    let jRap = 3;
    if (rap && T >= rap.laco[0]) jRap = Math.min(3, Math.floor(4 * prog(T, rap.laco) * 0.999));
    const jVis = rap ? jRap : j;

    // Q_i.
    voar(r.q, 'q', i, i ? rap.q : QVOO, SLOT.q);
    sub(r.rotq, 'Q', i + 1); r.rotq.style.opacity = T >= QVOO[1] ? 1 : 0;
    // K_j e V_j.
    if (rap) {
      for (const m of ['k', 'v']) { r[m].setAttribute('x', SLOT[m][0]); r[m].setAttribute('y', SLOT[m][1]); r[m].style.opacity = T >= rap.laco[0] ? 1 : 0.25; }
    } else if (j >= 0) {
      voar(r.k, 'k', j, J[j].voo, SLOT.k); voar(r.v, 'v', j, [J[j].voo[0] + 0.15, J[j].voo[1] + 0.15], SLOT.v);
    } else { r.k.style.opacity = 0; r.v.style.opacity = 0; }
    sub(r.rotk, 'K', Math.max(jVis, 0) + 1); sub(r.rotv, 'V', Math.max(jVis, 0) + 1);
    r.rotk.style.opacity = r.rotv.style.opacity = jVis >= 0 && T >= J[0].voo[1] ? 1 : 0;
    // Marcas nos tiles de origem.
    const marca = (rect, m, k, on) => { const [x, y] = pos(m, k); rect.setAttribute('x', x - 4); rect.setAttribute('y', y - 4); rect.style.opacity = on ? 1 : 0; };
    marca(r.marcaQ, 'q', i, T > QVOO[0] && T < 19.95);
    marca(r.marcaK, 'k', Math.max(jVis, 0), jVis >= 0 && T < 19.95);
    marca(r.marcaV, 'v', Math.max(jVis, 0), jVis >= 0 && T < 19.95);

    // Tile S/P: varredura, exponencial e descarte.
    const w = j >= 0 ? J[j] : null;
    let ativa = -1;
    if (w && !rap) {
      const varre = prog(T, w.varre), ex = prog(T, w.exp), some = prog(T, w.desc);
      const k = Math.floor(16 * varre * 0.9999);
      r.cel.forEach((c, idx) => {
        const vis = T >= w.varre[0] && idx <= k;
        c.style.opacity = vis ? lerp(1, PADRAO[idx], ex) : 0;
        c.setAttribute('fill', ex > 0.5 ? COR.p : COR.s);
      });
      r.sGrupo.style.opacity = T >= w.varre[0] ? 1 - some : 0;
      const varrendo = dentro(T, w.varre);
      r.faixaQ.setAttribute('y', SLOT.q[1] + Math.floor(k / 4) * TH / 4); r.faixaK.setAttribute('y', SLOT.k[1] + (k % 4) * TH / 4);
      r.faixaQ.style.opacity = r.faixaK.style.opacity = varrendo ? 1 : 0;
      r.rotS.replaceChildren();
      r.rotS.append(ex > 0.5 ? 'P\u0303' : 'S');
      r.rotS.style.opacity = T >= w.varre[0] ? 1 - some : 0;
      r.descartado.style.opacity = dentro(T, w.desc) ? 1 : 0;
      r.setas.style.opacity = dentro(T, w.acc) ? 1 : 0;
      if (varrendo) ativa = 0; else if (dentro(T, w.exp)) ativa = 1; else if (dentro(T, w.resc) || dentro(T, w.acc)) ativa = 2;
    } else {
      r.sGrupo.style.opacity = 0; r.rotS.style.opacity = 0; r.descartado.style.opacity = 0;
      r.setas.style.opacity = 0; r.faixaQ.style.opacity = r.faixaK.style.opacity = 0;
    }

    // Saída parcial O_i, máximo e soma.
    let nivel = 0, mx = 0, sm = 0, corrigindo = false;
    J.forEach((jw, k) => {
      if (T < jw.exp[0]) return;
      const ex = prog(T, jw.exp);
      mx = lerp(k ? MAX[k - 1] : 0, MAX[k], ex);
      const antes = k ? ACC[k - 1] : 0, somaAntes = k ? SOMA[k - 1] : 0;
      const pr = jw.resc ? prog(T, jw.resc) : 1, f = FATOR[k];
      if (jw.resc && dentro(T, jw.resc)) corrigindo = true;
      const corrigido = lerp(antes, antes * f, pr), somaCorr = lerp(somaAntes, somaAntes * f, pr);
      nivel = T >= (jw.resc ? jw.resc[1] : jw.exp[1]) ? lerp(antes * f, ACC[k], prog(T, jw.acc)) : corrigido;
      sm = lerp(somaCorr, SOMA[k], prog(T, jw.acc));
    });
    const norm = prog(T, NORM);
    if (T >= NORM[0]) { nivel = lerp(ACC[3], 1, norm); ativa = dentro(T, NORM) ? 3 : ativa; }
    if (rap) { nivel = T >= rap.laco[0] ? prog(T, rap.laco) : 0; mx = sm = nivel * 0.8; }
    const oVisivel = T >= 2.6 && (rap ? T < rap.o[0] : T < OVOO[0]);
    r.oSlot.style.opacity = T >= 2.6 ? 1 : 0;
    r.oFill.setAttribute('height', TH * nivel); r.oFill.setAttribute('y', SLOT.o[1] + TH * (1 - nivel));
    r.oFill.setAttribute('x', SLOT.o[0]);
    r.oFill.style.opacity = oVisivel ? lerp(0.55, 1, norm) : 0;
    sub(r.rotO, 'O', i + 1); r.rotO.style.opacity = T >= 2.6 ? 1 : 0;
    r.fator.style.opacity = corrigindo ? 1 : 0;
    r.barras.max.setAttribute('width', 200 * mx); r.barras.soma.setAttribute('width', 200 * sm);
    // Gravação de O_i: o tile cheio volta para a memória global.
    const gravado = k => (k === 0 && T >= OVOO[1]) || RAP.some(f => f.i === k && T >= f.o[1]);
    r.hbm.o.forEach((t, k) => { t.classList.toggle('cheio', gravado(k)); });
    const voando = (!rap && dentro(T, OVOO)) ? [OVOO, 0] : rap && dentro(T, rap.o) ? [rap.o, rap.i] : null;
    if (voando) {
      const p = prog(T, voando[0]), [x1, y1] = pos('o', voando[1]);
      r.oFill.setAttribute('x', lerp(SLOT.o[0], x1, p)); r.oFill.setAttribute('y', lerp(SLOT.o[1], y1, p));
      r.oFill.setAttribute('height', TH); r.oFill.style.opacity = 1;
    }
    r.contas.forEach((d, k) => d.classList.toggle('ativa', k === ativa));
  }

  return { ETAPAS, FIM: 20, construir, desenhar };
})();

// Utilitários das cenas do MARLIN e do QServe (o FlashAttention tem os seus, equivalentes).
const U = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs = {}, parent, text) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    if (parent) parent.append(e);
    return e;
  };
  const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  const prog = (T, [a, b]) => ease((T - a) / (b - a));
  const dentro = (T, w) => !!w && T >= w[0] && T < w[1];
  const lerp = (a, b, t) => a + (b - a) * t;
  // Moldura padrão: memória global à esquerda, chip à direita, contas embaixo à direita.
  function moldura(svg, tituloChip) {
    el('rect', { x: 14, y: 10, width: 410, height: 450, rx: 16, class: 'regiao hbm' }, svg);
    el('text', { x: 30, y: 36, class: 'tit-regiao hbm' }, svg, 'Memória global (HBM/GDDR)');
    el('rect', { x: 452, y: 10, width: 534, height: 450, rx: 16, class: 'regiao sram' }, svg);
    el('text', { x: 468, y: 36, class: 'tit-regiao sram' }, svg, tituloChip);
    el('text', { x: 408, y: 36, class: 'sub-regiao fim' }, svg, 'grande, porém lenta');
    el('text', { x: 970, y: 36, class: 'sub-regiao fim' }, svg, 'pequeno, muito mais rápido');
  }
  function contas(svg, lista) {
    const fo = el('foreignObject', { x: 468, y: 352, width: 506, height: 100 }, svg);
    const caixa = document.createElement('div');
    caixa.className = 'contas';
    const itens = lista.map(tex => { const d = document.createElement('div'); d.innerHTML = math(tex); caixa.append(d); return d; });
    fo.append(caixa);
    return itens;
  }
  const mover = (g, x, y, s = 1) => g.setAttribute('transform', `translate(${x} ${y}) scale(${s})`);
  const ver = (e, o) => { e.style.opacity = o; };
  return { el, ease, prog, dentro, lerp, moldura, contas, mover, ver };
})();

// MARLIN: pesos de 4 bits reorganizados na memória global; carga, conversão em paralelo para FP16 e
// multiplicação nos Tensor Cores; pipeline com três tiles em três etapas ao mesmo tempo.
const marlinCena = (() => {
  const { el, prog, dentro, lerp, moldura, contas, mover, ver } = U;
  const G = ['#9d8cf5', '#f0679a', '#ffb470', '#5fb3ff'];          // conjunto de threads que lê cada tile
  const GRUPO = [0, 2, 1, 3, 1, 3, 0, 2, 2, 0, 3, 1, 3, 1, 2, 0];   // grade original, misturada
  const T0 = [50, 84], TL = 58, NB = 11;                           // grade 4 × 4; largura de um peso de 4 bits
  const BAR = g => [30 + g * 96, 400];                              // tira na ordem de leitura
  const BUF = [474, 72], REG = [600, 72], ROW = [600, 140], CW = 44;
  const XH = [340, 84, 50, 110], YH = [340, 252, 50, 110];
  const XS = [474, 224, 50, 90], TC = [566, 220, 196, 96], YA = [800, 224, 50, 90];
  const ETAPAS = [[0, 1.6], [1.6, 3.2], [3.2, 5.0], [5.0, 8.4], [8.4, 11.4], [11.4, 20.2]];
  const COMP = [1.9, 2.9], ORD = [3.4, 4.8], XVOO = [8.5, 9.1], YVOO = [19.1, 19.8];
  const CIC = c => 11.5 + c * 1.5;
  const CRON = [{ carga: [5.2, 5.9], mov: null, conv: [6.1, 7.7], calc: [9.3, 10.8] }];
  for (let g = 1; g < 4; g++)
    CRON.push({ carga: [CIC(g - 1), CIC(g - 1) + 1.0], mov: [CIC(g), CIC(g) + 0.3], conv: [CIC(g) + 0.3, CIC(g) + 1.2], calc: [CIC(g + 1), CIC(g + 1) + 1.2] });

  function construir(container) {
    const svg = el('svg', { viewBox: '0 0 1000 470', class: 'cena', role: 'img',
      'aria-label': 'Animação do MARLIN: os pesos W passam de 16 para 4 bits e são reorganizados na ordem de leitura; cada tile é carregado, convertido para FP16 em paralelo nos registradores e multiplicado por X nos Tensor Cores; no pipeline, três tiles ocupam três etapas ao mesmo tempo, e Y volta para a memória global.' });
    moldura(svg, 'No chip: SRAM e registradores');
    const r = { tiles: [], packed: [], fp: [] };
    r.rotW = el('text', { x: T0[0] + 2 * TL - 20, y: 70, class: 'letra' }, svg, 'W');
    r.rotWfmt = el('text', { x: T0[0] + 2 * TL - 2, y: 70, class: 'rot' }, svg, '16 bits por peso');
    GRUPO.forEach(g => r.tiles.push(el('rect', { rx: 3, fill: G[g], class: 'tile-w' }, svg)));
    r.rotOrdem = el('text', { x: 30, y: 388, class: 'rot' }, svg, '4 bits, na ordem em que as threads leem');
    el('text', { x: XH[0] + XH[2] / 2, y: 70, class: 'letra' }, svg, 'X');
    el('rect', { x: XH[0], y: XH[1], width: XH[2], height: XH[3], rx: 3, class: 'bloco-x' }, svg);
    el('text', { x: YH[0] + YH[2] / 2, y: YH[1] - 12, class: 'letra' }, svg, 'Y');
    r.yHbm = el('rect', { x: YH[0], y: YH[1], width: YH[2], height: YH[3], rx: 3, class: 'vazio-y' }, svg);
    el('text', { x: BUF[0], y: BUF[1] - 12, class: 'rot' }, svg, 'SRAM');
    el('rect', { x: BUF[0] - 4, y: BUF[1] - 4, width: 8 * NB + 8, height: 44, rx: 6, class: 'vaga' }, svg);
    el('text', { x: REG[0], y: REG[1] - 12, class: 'rot' }, svg, 'registrador');
    el('rect', { x: REG[0] - 4, y: REG[1] - 4, width: 8 * NB + 8, height: 44, rx: 6, class: 'vaga' }, svg);
    r.rotConv = el('text', { x: REG[0] + 8 * NB + 18, y: REG[1] + 24, class: 'rot destaque' }, svg, '→ 2 pesos por vez');
    r.rotFp = el('text', { x: ROW[0], y: ROW[1] + 56, class: 'rot' }, svg, 'pesos em FP16');
    for (let g = 0; g < 4; g++) {
      const p = el('g', {}, svg);
      for (let k = 0; k < 8; k++) el('rect', { x: k * NB, y: 0, width: NB - 1, height: 36, rx: 2, fill: G[g], class: 'nibble' }, p);
      r.packed.push(p);
      const f = el('g', {}, svg);
      for (let k = 0; k < 8; k++) el('rect', { x: k * CW, y: 0, width: CW - 3, height: 36, rx: 3, fill: G[g], class: 'cel-fp' }, f);
      r.fp.push(f);
    }
    r.xSlot = el('rect', { width: XS[2], height: XS[3], rx: 3, class: 'bloco-x' }, svg);
    r.rotXs = el('text', { x: XS[0] + XS[2] / 2, y: XS[1] - 12, class: 'letra peq' }, svg, 'X');
    r.tc = el('rect', { x: TC[0], y: TC[1], width: TC[2], height: TC[3], rx: 12, class: 'tc' }, svg);
    el('text', { x: TC[0] + TC[2] / 2, y: TC[1] + 54, class: 'rot centro forte' }, svg, 'Tensor Cores');
    el('text', { x: YA[0] + YA[2] / 2, y: YA[1] - 12, class: 'letra peq' }, svg, 'Y');
    el('rect', { x: YA[0], y: YA[1], width: YA[2], height: YA[3], rx: 3, class: 'vazio-y' }, svg);
    r.yFill = el('rect', { x: YA[0], width: YA[2], rx: 3, class: 'cheio-y' }, svg);
    r.etq = [['carregar', BUF[0] + 44, 128, 'centro'], ['converter', 948, 196, 'fim'], ['calcular', TC[0] + TC[2] / 2, 336, 'centro']]
      .map(([t, x, y, a]) => el('text', { x, y, class: 'etapa-pipe ' + a }, svg, t));
    r.mesmoTempo = el('text', { x: 700, y: 128, class: 'rot destaque' }, svg, '3 tiles em 3 etapas, ao mesmo tempo');
    r.contas = contas(svg, [String.raw`Y = X\,W`, String.raw`W:\ 16 \to 4\ \text{bits}`,
      String.raw`4\ \text{bits} \to \text{FP16}`, String.raw`\text{3 etapas ao mesmo tempo}`]);
    container.append(svg);
    return r;
  }

  function desenhar(r, T) {
    const ap = prog(T, [0, 0.6]), comp = prog(T, COMP), ord = prog(T, ORD);
    const ordem = [0, 0, 0, 0];
    r.tiles.forEach((t, k) => {
      const g = GRUPO[k], idx = ordem[g]++;
      const x0 = T0[0] + (k % 4) * TL, y0 = T0[1] + Math.floor(k / 4) * TL;
      const w0 = lerp(TL - 4, (TL - 4) / 4, comp);
      const [bx, by] = BAR(g);
      t.setAttribute('x', lerp(x0, bx + idx * 2 * NB, ord)); t.setAttribute('y', lerp(y0, by, ord));
      t.setAttribute('width', lerp(w0, 2 * NB - 1, ord)); t.setAttribute('height', lerp(TL - 4, 36, ord));
      ver(t, ap);
    });
    r.rotWfmt.textContent = comp > 0.5 ? '4 bits por peso: ¼ do espaço' : '16 bits por peso';
    ver(r.rotW, 1 - ord); ver(r.rotWfmt, 1 - ord); ver(r.rotOrdem, ord);
    let carregando = false, convertendo = false, calculando = false;
    CRON.forEach((c, g) => {
      const [bx, by] = BAR(g), destino = g === 0 ? REG : BUF;
      const pc = prog(T, c.carga);
      let x = lerp(bx, destino[0], pc), y = lerp(by, destino[1], pc);
      if (c.mov) { const pm = prog(T, c.mov); x = lerp(x, REG[0], pm); y = lerp(y, REG[1], pm); }
      mover(r.packed[g], x, y);
      const fim = c.conv[1] + (g === 0 ? 0.6 : 0.2);
      ver(r.packed[g], T > c.carga[0] && T < fim + 0.2 ? 1 - prog(T, [fim, fim + 0.2]) : 0);
      const pv = Math.max(0, Math.min(1, (T - c.conv[0]) / (c.conv[1] - c.conv[0])));
      const par = Math.min(3, Math.floor(pv * 4));
      [...r.packed[g].children].forEach((n, k) => n.classList.toggle('ativo', dentro(T, c.conv) && Math.floor(k / 2) === par));
      [...r.fp[g].children].forEach((n, k) => ver(n, T >= c.conv[0] && (pv >= 1 || Math.floor(k / 2) <= par) ? 1 : 0));
      const pk = prog(T, [c.calc[0], c.calc[0] + 0.45]);
      mover(r.fp[g], lerp(ROW[0], TC[0] + 30, pk), lerp(ROW[1], TC[1] + 30, pk), lerp(1, 0.35, pk));
      ver(r.fp[g], T >= c.calc[0] + 0.45 ? 0 : 1);
      if (dentro(T, c.carga)) carregando = true;
      if (dentro(T, c.conv)) convertendo = true;
      if (dentro(T, c.calc)) calculando = true;
    });
    const px = prog(T, XVOO);
    r.xSlot.setAttribute('x', lerp(XH[0], XS[0], px)); r.xSlot.setAttribute('y', lerp(XH[1], XS[1], px));
    ver(r.xSlot, T > XVOO[0] ? 1 : 0); ver(r.rotXs, T >= XVOO[1] ? 1 : 0.35);
    let y = 0;
    CRON.forEach(c => { y += 0.25 * prog(T, [c.calc[0] + 0.45, c.calc[1]]); });
    const py = prog(T, YVOO);
    r.yFill.setAttribute('x', lerp(YA[0], YH[0], py));
    r.yFill.setAttribute('y', lerp(YA[1] + YA[3] * (1 - y), YH[1], py));
    r.yFill.setAttribute('height', T >= YVOO[0] ? lerp(YA[3], YH[3], py) : YA[3] * y);
    ver(r.yFill, T >= YVOO[1] ? 0 : 1);
    r.yHbm.classList.toggle('cheio-y', T >= YVOO[1]);
    r.tc.classList.toggle('ativo', calculando);
    const pipe = T >= ETAPAS[5][0];
    [carregando, convertendo, calculando].forEach((on, k) => ver(r.etq[k], pipe && T < YVOO[0] ? (on ? 1 : 0.25) : 0));
    ver(r.mesmoTempo, pipe && carregando && convertendo && calculando ? 1 : 0);
    ver(r.rotConv, convertendo && !pipe ? 1 : 0);
    ver(r.rotFp, T >= ETAPAS[3][0] ? 1 : 0);
    let ativa = -1;
    if (T < ETAPAS[0][1]) ativa = 0;
    else if (T < ETAPAS[2][1]) ativa = 1;
    else if (T < ETAPAS[3][1]) ativa = 2;
    else if (T < ETAPAS[4][1]) ativa = 0;
    else if (T < YVOO[0]) ativa = 3;
    r.contas.forEach((d, k) => d.classList.toggle('ativa', k === ativa));
  }
  return { ETAPAS, construir, desenhar };
})();

// QServe: o problema do W4A4 (desquantização repetida nos CUDA Cores) e as três escolhas do W4A8KV4.
const qserveCena = (() => {
  const { el, prog, dentro, lerp, moldura, contas, ver } = U;
  const ETAPAS = [[0, 2.4], [2.4, 7.4], [7.4, 9.2], [9.2, 10.6], [10.6, 15.2], [15.2, 21.2]];
  const TC = [580, 70, 170, 84], CUDA = [790, 70, 170, 84], ACC = [580, 196, 170, 40];
  const VOO = [0.6, 1.4];
  const W4A4 = [0, 1, 2, 3].map(i => { const t = 2.8 + i * 1.1; return { tc: [t, t + 0.35], ida: [t + 0.35, t + 0.6], dq: [t + 0.6, t + 0.9], volta: [t + 0.9, t + 1.1] }; });
  const W4A8 = [0, 1, 2, 3].map(i => { const t = 11.0 + i * 0.75; return { tc: [t, t + 0.35], soma: [t + 0.35, t + 0.65] }; });
  const UMA = [14.1, 14.7], TEMPO4 = [2.8, 7.2], TEMPO8 = [11.0, 14.7];
  const TOKENS = [0, 1, 2, 3, 4].map(k => 15.6 + k * 1.05);

  function construir(container) {
    const svg = el('svg', { viewBox: '0 0 1000 470', class: 'cena', role: 'img',
      'aria-label': 'Animação do QServe: em W4A4, cada soma parcial dos Tensor Cores INT4 é desquantizada nos CUDA Cores a cada iteração; em W4A8KV4, os pesos em 4 bits reduzem os bytes lidos, as ativações em 8 bits permitem somar nos Tensor Cores INT8 e converter só no fim, e o KV cache em 4 bits reduz a leitura a cada novo token, o que importa em contextos longos.' });
    moldura(svg, 'No chip');
    const r = {};
    el('text', { x: 40, y: 70, class: 'letra' }, svg, 'W');
    r.wFp16 = el('rect', { x: 70, y: 52, width: 320, height: 24, rx: 3, class: 'fantasma' }, svg);
    r.w = el('rect', { x: 70, y: 52, width: 80, height: 24, rx: 3, class: 'bloco-w' }, svg);
    r.wRot = el('text', { x: 70, y: 96, class: 'rot' }, svg, 'pesos em 4 bits');
    el('text', { x: 40, y: 136, class: 'letra' }, svg, 'X');
    r.x = el('rect', { x: 70, y: 118, width: 80, height: 24, rx: 3, class: 'bloco-a' }, svg);
    r.xRot = el('text', { y: 136, class: 'rot' }, svg, '');
    r.voos = [['bloco-w', 52], ['bloco-a', 118]].map(([c, y]) => el('rect', { x: 70, y, width: 80, height: 24, rx: 3, class: c }, svg));
    r.kvTit = el('text', { x: 30, y: 196, class: 'rot forte' }, svg, 'KV cache: uma linha por token anterior');
    r.kvRot = [el('text', { x: 40, y: 222, class: 'rot' }, svg, 'em 16 bits'), el('text', { x: 250, y: 222, class: 'rot' }, svg, 'em 4 bits')];
    r.kv16 = []; r.kv4 = [];
    for (let k = 0; k < 8; k++) {
      r.kv16.push(el('rect', { x: 40, y: 232 + k * 20, width: 160, height: 14, rx: 3, class: 'kv16' }, svg));
      r.kv4.push(el('rect', { x: 250, y: 232 + k * 20, width: 40, height: 14, rx: 3, class: 'kv4' }, svg));
    }
    r.leitura = el('rect', { x: 34, width: 270, height: 18, rx: 4, class: 'leitura' }, svg);
    r.lidosTit = el('text', { x: 30, y: 412, class: 'rot' }, svg, 'lidos a cada token');
    r.lidos16 = el('rect', { x: 180, y: 400, height: 14, rx: 3, class: 'kv16' }, svg);
    r.lidos4 = el('rect', { x: 180, y: 422, height: 14, rx: 3, class: 'kv4' }, svg);
    r.tc = el('rect', { x: TC[0], y: TC[1], width: TC[2], height: TC[3], rx: 12, class: 'tc' }, svg);
    el('text', { x: TC[0] + TC[2] / 2, y: TC[1] + 38, class: 'rot centro forte' }, svg, 'Tensor Cores');
    r.tcFmt = el('text', { x: TC[0] + TC[2] / 2, y: TC[1] + 62, class: 'rot centro' }, svg, 'INT4');
    r.cuda = el('rect', { x: CUDA[0], y: CUDA[1], width: CUDA[2], height: CUDA[3], rx: 12, class: 'cuda' }, svg);
    el('text', { x: CUDA[0] + CUDA[2] / 2, y: CUDA[1] + 38, class: 'rot centro forte' }, svg, 'CUDA Cores');
    r.cudaRot = el('text', { x: CUDA[0] + CUDA[2] / 2, y: CUDA[1] + 62, class: 'rot centro' }, svg, 'desquantizam');
    el('text', { x: ACC[0] - 12, y: ACC[1] + 26, class: 'rot fim' }, svg, 'soma');
    el('rect', { x: ACC[0], y: ACC[1], width: ACC[2], height: ACC[3], rx: 6, class: 'vaga' }, svg);
    r.acc = el('rect', { x: ACC[0], y: ACC[1], height: ACC[3], rx: 6, class: 'cheio-y' }, svg);
    r.parcial = el('rect', { width: 20, height: 20, rx: 4, class: 'parcial' }, svg);
    r.saida = el('text', { x: ACC[0] + ACC[2] + 16, y: ACC[1] + 26, class: 'rot destaque' }, svg, '→ converte uma vez');
    r.tempoTit = el('text', { x: 468, y: 291, class: 'rot' }, svg, 'tempo');
    r.tempo4 = el('rect', { x: 540, y: 277, height: 18, rx: 4, class: 'tempo-ruim' }, svg);
    r.tempo4Rot = el('text', { y: 291, class: 'rot' }, svg, 'W4A4');
    r.tempo8 = el('rect', { x: 540, y: 307, height: 18, rx: 4, class: 'tempo-bom' }, svg);
    r.tempo8Rot = el('text', { y: 321, class: 'rot' }, svg, 'W4A8');
    r.contas = contas(svg, [String.raw`\text{INT4} \times \text{INT4}`, String.raw`\text{desquantizar a cada iteração}`,
      String.raw`\text{W4A8} \to \text{INT8}`, String.raw`\text{KV cache}:\ 4\ \text{bits}`]);
    container.append(svg);
    return r;
  }

  function desenhar(r, T) {
    const e = ETAPAS.findIndex(([a, b]) => T < b), etapa = e < 0 ? 5 : e;
    const a8 = T >= 9.4, laco8 = T >= ETAPAS[4][0], kv = T >= ETAPAS[5][0];
    // Pesos: ficam em 4 bits; na etapa 3, o tracejado mostra o tamanho em FP16.
    ver(r.wFp16, prog(T, [7.6, 8.2]));
    r.w.classList.toggle('pulso', dentro(T, [8.2, 9.2]));
    r.wRot.textContent = T >= 7.6 ? 'pesos em 4 bits: ¼ dos bytes de FP16' : 'pesos em 4 bits';
    const xw = a8 ? lerp(80, 160, prog(T, [9.4, 10.0])) : 80;
    r.x.setAttribute('width', xw);
    r.xRot.setAttribute('x', 70 + xw + 10);
    r.xRot.textContent = a8 ? 'ativações em 8 bits' : 'ativações em 4 bits';
    // Etapa 1: cópias de W e X vão até os Tensor Cores.
    const pv = prog(T, VOO);
    r.voos.forEach((v, k) => {
      v.setAttribute('x', lerp(70, TC[0] + 45, pv)); v.setAttribute('y', lerp(k ? 118 : 52, TC[1] + 30, pv));
      ver(v, dentro(T, [VOO[0], VOO[1] + 0.2]) ? 1 - prog(T, [VOO[1], VOO[1] + 0.2]) : 0);
    });
    r.tcFmt.textContent = a8 ? 'INT8' : 'INT4';
    r.cudaRot.textContent = a8 ? 'só no fim' : 'desquantizam';
    let acc = 0, px = null, cudaOn = false, tcOn = dentro(T, [1.4, 2.4]);
    if (!laco8) {
      W4A4.forEach(it => {
        if (dentro(T, it.tc)) tcOn = true;
        if (dentro(T, it.dq)) { cudaOn = true; px = [CUDA[0] + CUDA[2] / 2 - 10, TC[1] + 6]; }
        if (dentro(T, it.ida)) { const p = prog(T, it.ida); px = [lerp(TC[0] + TC[2] - 30, CUDA[0] + 20, p), TC[1] + 6]; }
        if (dentro(T, it.volta)) { const p = prog(T, it.volta); px = [lerp(CUDA[0] + 70, ACC[0] + 60, p), lerp(TC[1] + 6, ACC[1] + 10, p)]; }
        acc += 0.25 * prog(T, it.volta);
      });
    } else {
      W4A8.forEach(it => {
        if (dentro(T, it.tc)) tcOn = true;
        if (dentro(T, it.soma)) { const p = prog(T, it.soma); px = [TC[0] + 75, lerp(TC[1] + TC[3] - 20, ACC[1] + 10, p)]; }
        acc += 0.25 * prog(T, it.soma);
      });
      if (dentro(T, UMA)) cudaOn = true;
    }
    r.tc.classList.toggle('ativo', tcOn);
    r.cuda.classList.toggle('ativo', cudaOn);
    r.cuda.classList.toggle('bom', a8);
    r.acc.setAttribute('width', ACC[2] * acc);
    if (px) { r.parcial.setAttribute('x', px[0]); r.parcial.setAttribute('y', px[1]); }
    ver(r.parcial, px ? 1 : 0);
    ver(r.saida, laco8 && T >= UMA[0] ? 1 : 0);
    const w4 = 380 * prog(T, TEMPO4), w8 = 260 * prog(T, TEMPO8);
    r.tempo4.setAttribute('width', w4); r.tempo4Rot.setAttribute('x', 548 + w4); ver(r.tempo4Rot, w4 > 0 ? 1 : 0);
    r.tempo8.setAttribute('width', w8); r.tempo8Rot.setAttribute('x', 548 + w8); ver(r.tempo8Rot, w8 > 0 ? 1 : 0);
    ver(r.tempoTit, w4 > 0 ? 1 : 0);
    // KV cache: a cada token entra uma linha, e a atenção relê todas.
    const novos = TOKENS.filter(t => T >= t).length, linhas = 3 + novos;
    r.kv16.forEach((b, k) => ver(b, kv && k < linhas ? 1 : 0));
    r.kv4.forEach((b, k) => ver(b, kv && k < linhas ? 1 : 0));
    [r.kvTit, ...r.kvRot].forEach(t => ver(t, kv ? 1 : 0));
    const atual = TOKENS.filter(t => T >= t).pop();
    if (kv && atual !== undefined && T < atual + 0.85) {
      const p = prog(T, [atual + 0.1, atual + 0.85]);
      r.leitura.setAttribute('y', 230 + p * (linhas - 1) * 20); ver(r.leitura, 1);
    } else ver(r.leitura, 0);
    r.lidos16.setAttribute('width', 26 * linhas); r.lidos4.setAttribute('width', 6.5 * linhas);
    [r.lidosTit, r.lidos16, r.lidos4].forEach(t => ver(t, kv ? 1 : 0));
    const ativa = [0, 1, 2, 2, 2, 3][etapa];
    r.contas.forEach((d, k) => d.classList.toggle('ativa', k === ativa));
  }
  return { ETAPAS, construir, desenhar };
})();

const labs = [
  {
    name: 'FlashAttention', color: '#65dfcc', title: 'Atenção em tiles', zone: 'Memória global ↔ SRAM', cena: faCena,
    cores: [['#2fd1c1', 'Q', 'consultas'], ['#9d8cf5', 'K', 'chaves'], ['#ffb470', 'V', 'valores'],
      ['#65dfcc', String.raw`S,\ \tilde{P}`, 'só na SRAM'], ['#a8d65a', 'O', 'saída']],
    steps: [
      ['Memória global e SRAM', String.raw`$Q$, $K$ e $V$ ficam na memória global, grande porém lenta. A SRAM fica no chip, junto do cálculo: ≈ 10× mais rápida, mas pequena. Por isso, as matrizes são divididas em tiles.`],
      ['Carregar e calcular $S$', String.raw`O kernel copia $Q_1$, $K_1$ e $V_1$ para a SRAM e calcula o tile $S = Q_1K_1^{\top}/\sqrt{d}$: cada célula combina uma linha de $Q_1$ com uma linha de $K_1$.`],
      ['Softmax e acumular', String.raw`Cada escore vira um peso, $\tilde{P} = \exp(S - \text{máximo})$. O kernel guarda o máximo e a soma dos pesos, e soma $\tilde{P}V_1$ em $O_1$. Depois, $S$ e $\tilde{P}$ são descartados.`],
      ['Próximos tiles de $K$ e $V$', String.raw`O mesmo se repete com $K_2, V_2$, depois $K_3, V_3$… Quando surge um máximo maior, $O_1$ é corrigido pelo fator antes de receber o novo bloco.`],
      ['Gravar $O_1$', String.raw`No fim, $O_1$ é dividido pela soma dos pesos e só então vai para a memória global. $S$ e $\tilde{P}$ nunca saíram do chip.`],
      ['Repetir para cada $Q_i$', String.raw`O kernel repete o processo para os outros tiles de $Q$. No fim, $O$ está completo, sem que a matriz de atenção inteira tenha sido gravada.`]
    ]
  },
  {
    name: 'MARLIN', color: '#ffb470', title: 'Pesos de 4 bits até o resultado', zone: 'Kernel W4A16', cena: marlinCena,
    cores: [['linear-gradient(90deg,#9d8cf5 25%,#f0679a 25% 50%,#ffb470 50% 75%,#5fb3ff 75%)', 'W', 'pesos (cor = threads que leem)'],
      ['#2fd1c1', 'X', 'ativações em FP16'], ['#a8d65a', 'Y', 'saída'], ['#ff9a3c', '', 'Tensor Cores']],
    steps: [
      ['O gargalo: ler $W$', String.raw`Numa camada linear, $Y = XW$. No decode, $X$ tem poucos tokens, e o tempo vai quase todo em ler os pesos $W$ da memória global.`],
      ['Pesos em 4 bits', String.raw`Cada peso passa de 16 para 4 bits: $W$ ocupa um quarto do espaço, e há quatro vezes menos bytes para ler.`],
      ['Reorganizar uma vez', String.raw`Como os pesos não mudam, o MARLIN os reorganiza uma vez, antes da inferência, na ordem em que as threads vão lê-los. Cada cor é um conjunto de threads.`],
      ['Carregar e converter', String.raw`Um tile de 4 bits vai para um registrador. Instruções especializadas convertem dois pesos de cada vez para FP16, no próprio chip: a versão FP16 nunca vai para a memória global.`],
      ['Multiplicar nos Tensor Cores', String.raw`As ativações $X$ chegam em FP16. Os Tensor Cores multiplicam $X$ pelos pesos convertidos, e o resultado vai sendo somado em $Y$.`],
      ['Pipeline', String.raw`Enquanto um tile é calculado, o seguinte é convertido e o próximo é carregado. As três etapas se sobrepõem e escondem a espera pela memória. No fim, $Y$ volta para a memória global.`]
    ]
  },
  {
    name: 'QServe', color: '#c2a8ff', title: 'Do W4A4 ao W4A8KV4', zone: 'Inferência W4A8KV4', cena: qserveCena,
    cores: [['#9d8cf5', 'W', 'pesos'], ['#ffb470', 'X', 'ativações'], ['#ff5a4f', '', 'desquantização repetida'],
      ['#a8d65a', '', 'soma acumulada'], ['#2fd1c1', '', 'KV cache em 4 bits']],
    steps: [
      ['W4A4: a promessa', String.raw`Em W4A4, pesos e ativações têm 4 bits. Os Tensor Cores INT4 são os mais rápidos da GPU, então a expectativa era ganhar velocidade.`],
      ['O problema', String.raw`Os pesos usam escalas por grupo. Por isso, cada soma parcial dos Tensor Cores vai aos CUDA Cores para ser desquantizada, a cada iteração. Essa ida e volta deixa tudo lento.`],
      ['W4: menos bytes', String.raw`O QServe mantém os pesos em 4 bits: a GPU lê um quarto dos bytes que leria em FP16 (tracejado).`],
      ['A8: ativações em 8 bits', String.raw`As ativações passam a ter 8 bits, e a multiplicação vai para os Tensor Cores INT8.`],
      ['Somar e converter no fim', String.raw`Os pesos de 4 bits viram 8 bits no próprio chip. As somas ficam nos Tensor Cores INT8, e a conversão acontece uma vez só, no fim. O mesmo cálculo termina antes.`],
      ['KV4: contextos longos', String.raw`A cada novo token, a atenção relê todo o KV cache, que cresce com o contexto. Em 4 bits, cada leitura cai para um quarto, o que importa em contextos longos.`]
    ]
  }
];

const $ = id => document.getElementById(id);
const progress = labs.map(() => 0);
let current = 0;
const tabs = document.querySelector('[role=tablist]');
const origin = new URLSearchParams(location.search).get('origem');
$('retorno').href = 'index.html#' + (origin === 'encerramento' ? origin : 'capa');

function selectTab(index) {
  current = index;
  render();
}

labs.forEach((lab, index) => {
  const tab = document.createElement('button');
  tab.id = 'tab-' + index;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', 'painel');
  tab.textContent = lab.name;
  tab.onclick = () => selectTab(index);
  tab.onkeydown = event => {
    const dest = {ArrowRight: (index + 1) % labs.length, ArrowLeft: (index + 2) % labs.length, Home: 0, End: labs.length - 1}[event.key];
    if (dest === undefined) return;
    event.preventDefault();
    selectTab(dest);
    tabs.children[dest].focus();
  };
  tabs.append(tab);
});

// Legenda de cores da aba (mesmo formato nas três).
function drawMiniature(tab) {
  const item = ([cor, tex, texto]) => '<div class="chave-fa"><i style="background:' + cor + '"></i><span>' + (tex ? math(tex) + ' ' : '') + texto + '</span></div>';
  $('miniatura').innerHTML = '<figcaption>Cores</figcaption>' + labs[tab].cores.map(item).join('');
}

const comMath = texto => texto.replace(/\$([^$]+)\$/g, (_, tex) => math(tex));

// Cena animada: toca a janela de tempo da etapa e mantém o quadro final (movimento reduzido: só o final).
let quadroAnimacao = 0;
function tocarCena(cena, step) {
  cancelAnimationFrame(quadroAnimacao);
  const refs = cena.construir($('diagrama'));
  // Termina um instante antes do fim da janela, para não mostrar o primeiro quadro da etapa seguinte.
  const inicio = cena.ETAPAS[step][0], fim = cena.ETAPAS[step][1] - 0.01;
  const VEL = 1.25;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { cena.desenhar(refs, fim); return; }
  const t0 = performance.now();
  const quadro = agora => {
    const T = Math.min(fim, inicio + (agora - t0) / 1000 * VEL);
    cena.desenhar(refs, T);
    if (T < fim) quadroAnimacao = requestAnimationFrame(quadro);
  };
  cena.desenhar(refs, inicio);
  quadroAnimacao = requestAnimationFrame(quadro);
}

function render() {
  cancelAnimationFrame(quadroAnimacao);
  const lab = labs[current], step = progress[current];
  document.documentElement.style.setProperty('--ac', lab.color);
  Array.from(tabs.children).forEach((tab, i) => {
    tab.setAttribute('aria-selected', String(i === current));
    tab.tabIndex = i === current ? 0 : -1;
  });
  $('painel').setAttribute('aria-labelledby', 'tab-' + current);
  drawMiniature(current);
  $('tema').textContent = lab.title;
  $('local').textContent = lab.zone;
  $('contador').textContent = 'Etapa ' + (step + 1) + ' / ' + lab.steps.length;
  $('trilha').replaceChildren();
  $('diagrama').replaceChildren();
  lab.steps.forEach(([action], i) => {
    const choice = document.createElement('button');
    choice.innerHTML = '<span class="num">' + (i + 1) + '</span><span class="nome">' + comMath(action) + '</span>';
    choice.setAttribute('aria-label', 'Etapa ' + (i + 1) + '. ' + action.replace(/\$/g, ''));
    if (i === step) choice.setAttribute('aria-current', 'step');
    choice.onclick = () => {
      progress[current] = i;
      render();
      $('trilha').children[i].focus();
    };
    $('trilha').append(choice);
  });
  // Trechos entre $...$ na legenda são renderizados com KaTeX.
  tocarCena(lab.cena, step);
  $('legenda').innerHTML = comMath(lab.steps[step][1]);
  $('avancar').textContent = step === lab.steps.length - 1 ? '↺ Recomeçar' : 'Próxima etapa →';
}
$('avancar').onclick = () => {
  progress[current] = (progress[current] + 1) % labs[current].steps.length;
  render();
};
render();
