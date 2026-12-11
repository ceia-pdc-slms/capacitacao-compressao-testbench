"""
Destilação como método de compressão: professor, aluno e o que se perde.

    python destilacao.py                # 0. a conta: por que um modelo de 0,3B com qualidade sai de destilação (só Python)
    python destilacao.py --exemplo      # 1. na mão (numpy): rótulo × probabilidades, temperatura, KL direta × reversa
    python destilacao.py --professor    # 2. o que o Qwen2.5-0.5B ensina além do rótulo, em três frases (torch + transformers)
    python destilacao.py --destilar     # 3. uma destilação de verdade na CPU: o Qwen2.5-0.5B ensina um aluno ~150× menor,
                                        #    comparado com o mesmo aluno treinado só com os dados, e com o professor quantizado

Opções do --destilar: --passos 400, --cache pasta (logits do professor; padrão ~/.cache/pdc-destilacao),
--modelo pasta, --threads 4, --json arquivo.json.
"""
import argparse
import json
import math
import os
import subprocess
import sys
import time

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

AQUI = os.path.dirname(os.path.abspath(__file__))


def linha(c="-", n=92):
    print(c * n)


# =====================================================================
# 0. A conta: por que 0,3B com qualidade não sai de quantização
# =====================================================================
MODELOS = [("Qwen2.5-0.5B", 0.494), ("Qwen2.5-1.5B", 1.544), ("Qwen2.5-3B", 3.086), ("Qwen2.5-7B", 7.616)]


def conta():
    alvo = 0.3e9 * 2  # um modelo de 0,3B em FP16: 600 MB
    print("Quero um modelo que ocupe o mesmo que um de 0,3B em FP16: 600 MB de pesos.")
    print("Caminho A: pegar um modelo maior e quantizar até caber. Quantos bits por peso sobram?")
    linha()
    for nome, b in MODELOS:
        bits = alvo * 8 / (b * 1e9)
        aviso = "ok" if bits >= 4.5 else "arriscado" if bits >= 3.5 else "quebra"
        print(f"  {nome:<14} {b:5.2f} B parâmetros → {bits:5.2f} bits por peso   {aviso}")
    linha()
    print("Medido na semana 8 (Qwen2.5-0.5B): INT4 com grupos +26% de perplexidade; INT4 por canal +150%;")
    print("FP4 sem escala por bloco: quebrou. Abaixo de ~4 bits, modelo pequeno degrada rápido.")
    print("Então quantizar um maior só chega a ~0,3B-equivalente a partir de ~1B parâmetros.")
    print("\nCaminho B: treinar um modelo de 0,3B. Só com dados, modelos pequenos bons vêm de trilhões de tokens")
    print("(SmolLM2-360M: 4 trilhões). Com um professor, cada token ensina a distribuição inteira, não uma")
    print("palavra só: o Minitron chegou a modelos de 8B e 4B com até 40× menos tokens que treinar do zero.")
    print("\nCusto de uma destilação por logits: um forward do professor por token de treino, mais o treino do aluno.")
    for nome, b in MODELOS[1:]:
        print(f"  professor {nome:<13}: ~{2 * b:4.1f} GFLOP por token só para ouvir o professor "
              f"(1 bilhão de tokens → {2 * b * 1e9 * 1e9 / 1e18:5.1f} EFLOP)")
    print("\nConclusão: para 0,3B com qualidade, o tamanho vem de treinar pequeno; a qualidade vem do professor.")


# =====================================================================
# 1. Na mão
# =====================================================================
def exemplo():
    import numpy as np
    np.set_printoptions(precision=3, suppress=True)

    def softmax(z, T=1.0):
        e = np.exp((z - z.max()) / T)
        return e / e.sum()

    print("RÓTULO × PROFESSOR · 'O gato subiu no ...'")
    linha()
    vocab = ["telhado", "muro", "sofá", "carro", "céu"]
    logits = np.array([5.0, 4.1, 3.3, 1.2, -1.0])
    print(f"{'':<12}" + "".join(f"{v:>10}" for v in vocab))
    print(f"{'rótulo':<12}" + "".join(f"{x:>10.2f}" for x in [1, 0, 0, 0, 0]))
    for T in (1, 2, 4):
        print(f"{'prof. T=' + str(T):<12}" + "".join(f"{x:>10.2f}" for x in softmax(logits, T)))
    print("  O rótulo diz qual palavra veio. O professor diz também que 'muro' quase servia e 'céu' não.")
    print("  Com T maior, os 'quase' aparecem mais. A perda do aluno é KL(professor || aluno), × T².")
    linha()

    print("\nKL DIRETA × REVERSA · o professor tem dois jeitos de responder; o aluno só consegue um sino")
    linha()
    x = np.linspace(-6, 6, 241)
    g = lambda m, s: np.exp(-0.5 * ((x - m) / s) ** 2) / s
    p = 0.6 * g(-2, 0.7) + 0.4 * g(2.2, 0.7); p /= p.sum()
    melhor = {}
    for nome, f in (("direta  KL(p||q)", lambda q: np.sum(p * np.log(p / q))), ("reversa KL(q||p)", lambda q: np.sum(q * np.log(q / p)))):
        res = []
        for m in np.linspace(-4, 4, 81):
            for s in np.linspace(0.3, 4, 75):
                q = g(m, s) + 1e-12; q /= q.sum()
                res.append((f(np.maximum(q, 1e-300)), m, s))
        v, m, s = min(res)
        melhor[nome] = (m, s)
        print(f"  {nome}: o melhor sino tem centro {m:+.1f} e largura {s:.1f}")
    print("  Direta: o aluno se espalha para cobrir os dois jeitos e põe probabilidade no meio, onde o professor")
    print("  não poria nenhuma (na geração, isso vira texto estranho). Reversa: escolhe um jeito e faz bem (MiniLLM).")
    linha()

    print("\nPOUCOS DADOS · aluno linear, 10 classes, mesmo número de exemplos (o mesmo da semana 5)")
    linha()
    rng = np.random.default_rng(0)
    d, k = 20, 10
    W1, W2 = rng.normal(0, 1, (d, 64)), rng.normal(0, 1, (64, k))
    prof = lambda X: np.tanh(X @ W1) @ W2

    def treina(X, alvo, passos=3000, lr=0.5):
        A = np.zeros((d, k))
        for _ in range(passos):
            z = X @ A
            q = np.exp(z - z.max(1, keepdims=True)); q /= q.sum(1, keepdims=True)
            A -= lr * X.T @ (q - alvo) / len(X)
        return A

    Xt = rng.normal(0, 1, (5000, d)); yt = prof(Xt).argmax(1)
    for n in (20, 50, 200):
        acc = {"dado": [], "prof": []}
        for s in range(5):
            r = np.random.default_rng(100 + s)
            X = r.normal(0, 1, (n, d)); Z = prof(X)
            duro = np.eye(k)[Z.argmax(1)]
            mole = np.exp(Z / 2 - (Z / 2).max(1, keepdims=True)); mole /= mole.sum(1, keepdims=True)
            acc["dado"].append(((Xt @ treina(X, duro)).argmax(1) == yt).mean())
            acc["prof"].append(((Xt @ treina(X, mole)).argmax(1) == yt).mean())
        print(f"  {n:>4} exemplos: só o rótulo {np.mean(acc['dado']) * 100:5.1f}%   com o professor (T=2) {np.mean(acc['prof']) * 100:5.1f}%")
    linha()


# =====================================================================
# Utilidades com torch
# =====================================================================
def acha_modelo(caminho=None):
    if caminho:
        return caminho
    try:
        from huggingface_hub import snapshot_download
        return snapshot_download("Qwen/Qwen2.5-0.5B-Instruct", local_files_only=True)
    except Exception:
        return None


def precisa_torch():
    try:
        import torch  # noqa: F401
        import transformers  # noqa: F401
    except ImportError:
        sys.exit("Este modo precisa de torch e transformers: pip install torch transformers")


def memoria_livre_gb():
    try:
        import psutil
        return psutil.virtual_memory().available / 1e9
    except ImportError:
        return None


def carrega_professor(pasta, formato="FP32"):
    import torch
    from transformers import AutoModelForCausalLM
    m = AutoModelForCausalLM.from_pretrained(pasta, torch_dtype=torch.float32, low_cpu_mem_usage=True).eval()
    if formato != "FP32":
        def q(w, bits, g=None):
            o, i = w.shape
            x = w.reshape(-1, g) if g else w
            qmax = 2 ** (bits - 1) - 1
            e = x.abs().amax(1, keepdim=True).clamp(min=1e-12) / qmax
            return (torch.round(x / e).clamp(-qmax - 1, qmax) * e).reshape(o, i)
        f = {"INT8": lambda w: q(w, 8), "INT4 g32": lambda w: q(w, 4, 32)}[formato]
        with torch.no_grad():
            for k, mod in m.named_modules():
                if isinstance(mod, torch.nn.Linear) and "layers." in k:
                    mod.weight.copy_(f(mod.weight.data))
    return m


# =====================================================================
# 2. O professor
# =====================================================================
FRASES = ["O gato subiu no", "Para medir a velocidade do modelo, contamos os", "A capital do Brasil é a cidade de"]


def professor(pasta):
    precisa_torch()
    import torch
    from transformers import AutoTokenizer
    if not pasta:
        sys.exit("Modelo não encontrado. Baixe com: huggingface-cli download Qwen/Qwen2.5-0.5B-Instruct  (ou passe --modelo)")
    tok = AutoTokenizer.from_pretrained(pasta)
    m = carrega_professor(pasta)
    out = []
    for f in FRASES:
        x = tok(f, return_tensors="pt").input_ids
        with torch.no_grad():
            z = m(x).logits[0, -1].float()
        print(f"\n{f!r} → próximo token, segundo o Qwen2.5-0.5B (de {z.numel():_} possíveis)".replace("_", "."))
        top = torch.topk(z, 8).indices
        linhas = []
        for T in (1, 2, 4):
            p = torch.softmax(z / T, -1)
            linhas.append([float(p[i]) for i in top])
        print(f"   {'token':<16}" + "".join(f"{'T=' + str(T):>9}" for T in (1, 2, 4)))
        for j, i in enumerate(top):
            print(f"   {tok.decode([int(i)])!r:<16}" + "".join(f"{linhas[t][j] * 100:8.1f}%" for t in range(3)))
        p1 = torch.softmax(z, -1)
        h = float(-(p1 * torch.log(p1.clamp(min=1e-30))).sum())
        print(f"   o top-1 leva {linhas[0][0] * 100:.0f}%; o resto ({(1 - linhas[0][0]) * 100:.0f}%) é o que o rótulo não ensina. "
              f"Entropia: {h:.2f} nats (≈ dúvida entre {math.exp(h):.0f} tokens)")
        out.append({"frase": f, "tokens": [tok.decode([int(i)]) for i in top], "T1": linhas[0], "T2": linhas[1], "T4": linhas[2], "entropia": h})
    return {"professor": out}


# =====================================================================
# 3. Uma destilação de verdade
# =====================================================================
def corpus():
    """Português: os .md do repositório (validação = 1 a cada 10 arquivos). Fora do domínio: código e inglês
    da biblioteca padrão do Python, que o aluno nunca vê."""
    raiz = os.path.abspath(os.path.join(AQUI, "..", "..", ".."))
    try:
        arqs = subprocess.check_output(["git", "ls-files", "*.md"], cwd=raiz, text=True).split()
    except Exception:
        arqs = [os.path.relpath(os.path.join(d, f), raiz) for d, _, fs in os.walk(raiz) for f in fs if f.endswith(".md")]
    arqs = sorted(a for a in arqs if "compressao-2-destilacao" not in a)
    treino, val = [], []
    for i, a in enumerate(arqs):
        with open(os.path.join(raiz, a), encoding="utf-8", errors="ignore") as f:
            (val if i % 10 == 5 else treino).append(f.read())
    import inspect, textwrap, heapq, json.decoder, fractions
    fora = "\n\n".join(inspect.getsource(m) for m in (textwrap, heapq, json.decoder, fractions))
    return "\n\n".join(treino), "\n\n".join(val), fora


def logits_professor(m, ids, k=32, janela=512):
    """Para cada posição j, o que o professor prevê para j+1: top-k (índices, probabilidades),
    a probabilidade do token verdadeiro e o top-1."""
    import torch
    n = len(ids)
    idx = torch.zeros(n - 1, k, dtype=torch.int32)
    prob = torch.zeros(n - 1, k, dtype=torch.float16)
    p_verd = torch.zeros(n - 1)
    s = 0
    while s < n - 1:
        e = min(s + janela, n)
        x = torch.tensor(ids[s:e])[None]
        with torch.no_grad():
            p = torch.softmax(m(x).logits[0, :-1].float(), -1)
        t = torch.topk(p, k)
        idx[s:e - 1] = t.indices.int(); prob[s:e - 1] = t.values.half()
        p_verd[s:e - 1] = p.gather(1, torch.tensor(ids[s + 1:e])[:, None])[:, 0]
        s = e - 1
    return idx, prob, p_verd


def destilar(pasta, passos, cache, threads):
    precisa_torch()
    import torch
    import torch.nn as nn
    F = nn.functional
    from transformers import AutoTokenizer
    if threads:
        torch.set_num_threads(threads)
    if not pasta:
        sys.exit("Modelo não encontrado. Baixe com: huggingface-cli download Qwen/Qwen2.5-0.5B-Instruct  (ou passe --modelo)")
    tok = AutoTokenizer.from_pretrained(pasta)
    txt_tr, txt_val, txt_fora = corpus()
    ids_tr, ids_val = tok(txt_tr).input_ids, tok(txt_val).input_ids
    ids_fora = tok(txt_fora).input_ids[:6000]
    print(f"Corpus: {len(ids_tr):_} tokens de treino e {len(ids_val):_} de validação (os .md do repositório, em português);"
          f" {len(ids_fora):_} fora do domínio (código e inglês da biblioteca do Python).".replace("_", "."))

    # ---------- 1. ouvir o professor (uma vez; fica em cache) ----------
    os.makedirs(cache, exist_ok=True)
    arq = os.path.join(cache, f"professor_{len(ids_tr)}_{len(ids_val)}_{len(ids_fora)}.pt")
    if os.path.exists(arq):
        P = torch.load(arq)
        print(f"Logits do professor lidos de {arq}")
    else:
        livre = memoria_livre_gb()
        if livre is not None and livre < 3.0:
            sys.exit(f"Só {livre:.1f} GB de RAM livre; o professor em FP32 precisa de ~3 GB.")
        P = {}
        for fmt in ("FP32", "INT8", "INT4 g32"):
            t0 = time.time()
            m = carrega_professor(pasta, fmt)
            for nome, ids in (("treino", ids_tr), ("val", ids_val), ("fora", ids_fora)):
                if nome == "treino" and fmt != "FP32":
                    continue
                P[(fmt, nome)] = logits_professor(m, ids)
            del m
            print(f"  professor {fmt:<8} ouvido em {time.time() - t0:5.0f} s")
        torch.save(P, arq)

    # ---------- 2. o vocabulário do aluno: os tokens que aparecem no treino (+ 1 'outro') ----------
    vocab = sorted(set(ids_tr))
    mapa = torch.zeros(max(tok.vocab_size, len(tok)) + 1, dtype=torch.long)  # 0 = outro
    for j, t in enumerate(vocab):
        mapa[t] = j + 1
    V = len(vocab) + 1

    def alvo_mole(idx, prob, y):
        """Distribuição do professor restrita ao vocabulário do aluno e renormalizada. O que o professor
        põe em tokens que o aluno não tem é descartado (o aluno nunca acertaria esses tokens)."""
        q = torch.zeros(idx.shape[0], V)
        q.scatter_add_(1, mapa[idx.long()], prob.float())
        q[:, 0] = 0
        soma = q.sum(1, keepdim=True)
        vazio = soma[:, 0] < 1e-6  # top-32 todo fora do vocabulário: usa o rótulo
        q[vazio] = 0
        q[vazio, y[vazio]] = 1
        return q / q.sum(1, keepdim=True)

    idx_tr, prob_tr, _ = P[("FP32", "treino")]
    y_tr = mapa[torch.tensor(ids_tr[1:])]
    Q_tr = alvo_mole(idx_tr, prob_tr, y_tr)
    x_tr = mapa[torch.tensor(ids_tr)]

    # ---------- 3. o aluno ----------
    D, CAM, CAB, CTX = 192, 4, 4, 128

    class Aluno(nn.Module):
        def __init__(self):
            super().__init__()
            self.emb = nn.Embedding(V, D)
            self.pos = nn.Embedding(CTX, D)
            camada = nn.TransformerEncoderLayer(D, CAB, 4 * D, dropout=0.1, batch_first=True, norm_first=True, activation="gelu")
            self.blocos = nn.TransformerEncoder(camada, CAM, enable_nested_tensor=False)
            self.ln = nn.LayerNorm(D)
            self.register_buffer("mask", torch.triu(torch.full((CTX, CTX), float("-inf")), 1))

        def forward(self, x):
            t = x.shape[1]
            h = self.emb(x) + self.pos(torch.arange(t))
            h = self.blocos(h, mask=self.mask[:t, :t], is_causal=True)
            return self.ln(h) @ self.emb.weight.T  # saída amarrada à entrada

    n_aluno = sum(p.numel() for p in Aluno().parameters()) - CTX * D
    print(f"Aluno: {CAM} camadas, largura {D}, vocabulário de {V:_} tokens → {n_aluno / 1e6:.1f} M parâmetros "
          f"(professor: 494 M, {494e6 / n_aluno:.0f}× maior). Mesmo tokenizador do professor.".replace("_", "."))

    def treina(perda, fracao, semente=0):
        torch.manual_seed(semente)
        al = Aluno()
        opt = torch.optim.AdamW(al.parameters(), lr=3e-3, weight_decay=0.1)
        sched = torch.optim.lr_scheduler.OneCycleLR(opt, 3e-3, total_steps=passos, pct_start=0.1)
        lim = int((len(ids_tr) - 1) * fracao) - CTX
        g = torch.Generator().manual_seed(semente)
        al.train()
        for _ in range(passos):
            ini = torch.randint(0, lim, (16,), generator=g)
            pos = ini[:, None] + torch.arange(CTX)
            lp = F.log_softmax(al(x_tr[pos]), -1)
            ce = F.nll_loss(lp.reshape(-1, V), y_tr[pos].reshape(-1))
            kd = -(Q_tr[pos] * lp).sum(-1).mean()  # = KL(professor || aluno) + constante
            loss = {"dados": ce, "professor": kd, "mistura": 0.5 * ce + 0.5 * kd}[perda]
            opt.zero_grad(); loss.backward()
            nn.utils.clip_grad_norm_(al.parameters(), 1.0)
            opt.step(); sched.step()
        return al.eval()

    def avalia_aluno(al, ids, nome):
        idx, prob, _ = P[("FP32", nome)]
        x = mapa[torch.tensor(ids)]
        y = x[1:]
        nll, acerto, conta_top = [], 0, 0
        with torch.no_grad():
            for s in range(0, len(ids) - 1, CTX):
                e = min(s + CTX, len(ids) - 1)
                z = al(x[s:e][None])[0]
                z[:, 0] = float("-inf")  # 'outro' não é resposta: o aluno escolhe entre os tokens que conhece
                lp = F.log_softmax(z, -1)
                yy = y[s:e]
                ok = yy > 0
                nll.append(-lp[ok].gather(1, yy[ok][:, None])[:, 0])
                t1 = mapa[idx[s:e, 0].long()]
                ok1 = t1 > 0
                acerto += int((lp.argmax(-1)[ok1] == t1[ok1]).sum()); conta_top += int(ok1.sum())
        nll = torch.cat(nll)
        return math.exp(float(nll.mean())), acerto / max(conta_top, 1)

    def avalia_professor(fmt, ids, nome):
        idx, prob, pv = P[(fmt, nome)]
        ok = mapa[torch.tensor(ids[1:])] > 0  # mesmas posições do aluno
        ppl = math.exp(float(-torch.log(pv[ok].clamp(min=1e-30)).mean()))
        ref = P[("FP32", nome)][0][:, 0]
        return ppl, float((idx[:, 0] == ref).float().mean())

    # ---------- 4. as rodadas ----------
    res = {"alunos": [], "professores": []}
    linha()
    print(f"{passos} passos de 16 × {CTX} tokens para cada aluno. Perplexidade só nas posições cujo token certo está no vocabulário do aluno.")
    print(f"{'aluno treinado com':<20} {'dados usados':>13} {'perplex. val':>13} {'concorda c/ prof.':>18} {'perplex. fora':>14} {'concorda fora':>14} {'tempo':>7}")
    linha()
    for fr in (0.1, 0.3, 1.0):
        for perda in ("dados", "professor", "mistura"):
            t0 = time.time()
            al = treina(perda, fr)
            pv, cv = avalia_aluno(al, ids_val, "val")
            pf, cf = avalia_aluno(al, ids_fora, "fora")
            dt = time.time() - t0
            n_tok = int((len(ids_tr) - 1) * fr)
            print(f"{perda:<20} {n_tok:>13_} {pv:>13.1f} {cv * 100:>17.1f}% {pf:>14.1f} {cf * 100:>13.1f}% {dt:>6.0f}s".replace("_", "."))
            res["alunos"].append({"perda": perda, "fracao": fr, "tokens": n_tok, "ppl_val": round(pv, 2), "concorda_val": round(cv, 4),
                                  "ppl_fora": round(pf, 2), "concorda_fora": round(cf, 4), "segundos": round(dt)})
            del al
    linha()
    print(f"{'professor':<20} {'pesos':>13} {'perplex. val':>13} {'igual ao FP32':>18} {'perplex. fora':>14} {'igual fora':>14}")
    linha()
    for fmt, mb in (("FP32", 988), ("INT8", 630), ("INT4 g32", 474)):
        pv, cv = avalia_professor(fmt, ids_val, "val")
        pf, cf = avalia_professor(fmt, ids_fora, "fora")
        print(f"{fmt:<20} {str(mb) + ' MB':>13} {pv:>13.1f} {cv * 100:>17.1f}% {pf:>14.1f} {cf * 100:>13.1f}%")
        res["professores"].append({"formato": fmt, "pesos_mb": mb, "ppl_val": round(pv, 2), "igual_val": round(cv, 4),
                                   "ppl_fora": round(pf, 2), "igual_fora": round(cf, 4)})
    linha()
    print(f"Aluno: {n_aluno / 1e6:.1f} M parâmetros = {n_aluno * 2 / 1e6:.0f} MB em FP16. Professor em FP16: 988 MB (pesos das camadas quantizados nas linhas INT8/INT4).")
    print("Fora do domínio: o aluno nunca viu código nem inglês; o professor quantizado continua sendo o mesmo modelo.")
    res.update({"aluno_parametros": n_aluno, "vocab_aluno": V, "tokens_treino": len(ids_tr), "tokens_val": len(ids_val),
                "tokens_fora": len(ids_fora), "passos": passos})
    return res


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--exemplo", action="store_true")
    ap.add_argument("--professor", action="store_true")
    ap.add_argument("--destilar", action="store_true")
    ap.add_argument("--passos", type=int, default=400)
    ap.add_argument("--cache", default=os.path.join(os.path.expanduser("~"), ".cache", "pdc-destilacao"))
    ap.add_argument("--modelo")
    ap.add_argument("--threads", type=int)
    ap.add_argument("--json")
    a = ap.parse_args()
    out = None
    if a.exemplo:
        exemplo()
    elif a.professor:
        out = professor(acha_modelo(a.modelo))
    elif a.destilar:
        out = destilar(acha_modelo(a.modelo), a.passos, a.cache, a.threads)
    else:
        conta()
    if a.json and out is not None:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=1)
        print(f"\nsalvo em {a.json}")


if __name__ == "__main__":
    main()
