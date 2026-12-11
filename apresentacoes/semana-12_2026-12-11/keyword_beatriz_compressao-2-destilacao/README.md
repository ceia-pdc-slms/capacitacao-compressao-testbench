# Compressão 2/2 — destilação

Keyword da semana 12 (11/12/2026) · Beatriz

| Material | O que é |
|---|---|
| [Slides (PDF)](destilacao.pdf) | 17 slides: como a destilação funciona, uma destilação de verdade medida na CPU, por que um modelo de 0,3B com qualidade sai daqui e o que se perde. Quase todos têm embaixo uma faixa "Em palavras simples". O último é a resposta da pergunta da semana |
| [Slides (PPTX)](destilacao.pptx) | O original, com notas do apresentador e as fontes embutidas |
| [`destilacao.py`](destilacao.py) | A conta do 0,3B, a destilação na mão, o que o Qwen2.5-0.5B ensina além do rótulo e o experimento inteiro: professor, aluno e professor quantizado |

## Pergunta da semana

> O que se perde numa destilação que uma quantização preservaria?

**Resposta curta.** Perde-se o que o professor não mostrou. A quantização guarda o mesmo modelo com menos bits: todo o conhecimento continua lá, só um pouco borrado, e por igual. A destilação troca de modelo: o aluno só aprende o que o professor mostrou no texto de destilação, e só o que cabe nele.

1. **A cauda longa.** No experimento, fora do domínio do texto de destilação (código e inglês), o aluno ficou 1.257× pior que o professor e escolheu a mesma palavra que ele em só 1,8% das posições. O professor em INT4 piorou 18% em português e 16% fora: o mesmo tanto nos dois lados.
2. **Os erros e os comportamentos.** O aluno herda os erros do professor (o Qwen2.5-0.5B dá 30% para "São (Paulo)" como capital do Brasil). Formato, ferramentas e contexto longo só sobrevivem se estavam no texto de destilação.
3. **A garantia.** Quantizado, é o mesmo modelo um pouco pior. Destilado, é outro modelo: os benchmarks do professor não valem para o aluno, e é preciso medir tudo de novo.

**E mesmo assim** um modelo de 0,3B com qualidade não tem outro caminho. Para caber em 600 MB (um 0,3B em FP16), o Qwen2.5-1.5B teria 3,1 bits por peso e o 3B, 1,6, abaixo do piso de ~4 bits em que modelos pequenos quebram (semana 8). Treinar um 0,3B só com texto pede trilhões de tokens. Na prática as duas se somam: destila-se o aluno e depois ele é quantizado.

## Medido no notebook-bia

Intel Core i5-1135G7, 4 núcleos, só CPU, 04/12/2026. Python 3.12, PyTorch 2.7.1, transformers 4.49.

- **Professor:** Qwen2.5-0.5B-Instruct, 494 M parâmetros, congelado. Ouvido uma vez com janelas de 512 tokens: as 32 palavras mais prováveis em cada posição.
- **Aluno:** transformer de 4 camadas, largura 192, 2,5 M parâmetros (195× menor), mesmo tokenizador. O vocabulário dele são os 3.931 tokens que aparecem no texto de treino, mais um "outro".
- **Texto:** os `.md` deste repositório, em português. Treino: 41.989 tokens. Validação: 11.321 tokens de outros arquivos (1 a cada 10). Fora do domínio: 6.000 tokens de código e inglês da biblioteca do Python (`textwrap`, `heapq`, `json.decoder`, `fractions`).
- **Treino:** 400 passos de 16 × 128 tokens, AdamW, mesma semente para todos. "Só o texto" é α = 1; "só o professor" é α = 0; "mistura" é α = 0,5; sempre T = 1.

Perplexidade só nas posições cujo token certo está no vocabulário do aluno, iguais para todos; menor é melhor.

### Com quem o aluno aprende

| Texto de treino | Treinado com | Perplexidade (português) | Top-1 igual ao professor | Perplexidade (fora) |
|---|---|---|---|---|
| 4.198 tokens (10%) | só o texto | 172.690.980 | 9,0% | 1,7 × 10¹⁰ |
| | só o professor | 2.268 | 12,6% | 25.548 |
| | mistura | 3.310 | 11,4% | 51.378 |
| 12.596 tokens (30%) | só o texto | 10.027 | 16,6% | 5,6 × 10⁷ |
| | só o professor | 436 | 20,3% | 12.674 |
| | mistura | 386 | 19,2% | 20.911 |
| 41.988 tokens (100%) | só o texto | 162 | 21,0% | 7.696 |
| | só o professor | 197 | 24,4% | 5.595 |
| | mistura | **148** | 23,2% | 5.329 |

Com pouco texto, o aluno treinado só com o texto decora: cada aluno vê 819 mil tokens, então com 4,2 mil cada token passa ~200 vezes, e a perplexidade explode. O professor funciona como freio: 23× melhor com 30% do texto. Com o texto todo, a mistura vence; só o professor é o que mais concorda com ele, mas imita também os erros dele.

### O que se perde: professor quantizado × aluno

| Modelo | Pesos | Perplexidade (português) | Perplexidade (fora) | Top-1 igual ao professor FP32 (dentro / fora) |
|---|---|---|---|---|
| Professor FP32 | 988 MB em FP16 | 18,1 | 4,2 | 100% / 100% |
| Professor INT8 por canal | 630 MB | 18,1 | 4,2 | 97% / 98% |
| Professor INT4, grupo de 32 | 474 MB | 21,4 | 4,9 | 74% / 81% |
| Aluno (mistura, todo o texto) | 5 MB | 147,6 | 5.328,9 | 23% / 1,8% |

O aluno é 195× menor, então ser pior em português é esperado. O que importa é a diferença entre dentro e fora: 8× pior dentro, 1.257× pior fora. A perplexidade do professor é sobre os 151.936 tokens do vocabulário dele e a do aluno sobre 3.932, o que favorece o aluno, e mesmo assim ele perde.

### O que o professor ensina além do rótulo

Próximo token depois de "Para medir a velocidade do modelo, contamos os": " segundos" 17,8%, " dados" 7,7%, " valores" 7,6%, " pontos" 4,2%, " minutos" 4,2%, " números" 3,8%. Entropia de 4,5 nats: o professor fica em dúvida entre ~93 tokens, enquanto o texto ensina um só. Com T = 4, " segundos" cai para 0,0%: num vocabulário de 152 mil tokens, a temperatura alta joga a massa na cauda. Por isso, em LLM, T ≈ 1.

### O que não foi medido

O aluno é de brinquedo e foi treinado do zero em 42 mil tokens; um aluno de verdade (0,3B) treina em bilhões de tokens, numa GPU. Não foram medidos comportamentos (formato, ferramentas, contexto longo), só perplexidade e concordância. Não foi testada a KL reversa no experimento (só no `--exemplo`), nem a destilação pelo texto gerado ou pelos estados internos.

Um tropeço que ficou registrado: na primeira rodada, o que o professor punha em tokens fora do vocabulário do aluno ia para a categoria "outro", e o aluno aprendia a apostar nela. Agora o alvo do professor é restrito ao vocabulário do aluno e renormalizado.

## Como rodar

```bash
pip install numpy                       # --exemplo
pip install torch transformers          # --professor e --destilar

python destilacao.py               # 0. a conta: por que 0,3B com qualidade sai de destilação (só Python)
python destilacao.py --exemplo     # 1. rótulo × probabilidades, temperatura, KL direta × reversa, poucos dados
python destilacao.py --professor   # 2. o que o Qwen2.5-0.5B ensina além do rótulo, em três frases
python destilacao.py --destilar    # 3. o experimento inteiro
```

Opções do `--destilar`: `--passos 400`, `--threads 4`, `--json arquivo.json`, `--modelo pasta`, `--cache pasta`.

O modelo é lido do cache do Hugging Face (`Qwen/Qwen2.5-0.5B-Instruct`, 1 GB). Ouvir o professor (FP32, INT8 e INT4) levou ~11 minutos e fica guardado em `~/.cache/pdc-destilacao` (18 MB); depois, os 9 alunos levam ~5 minutos cada. Precisa de ~3 GB de RAM livre. O corpus é lido do próprio repositório (`git ls-files '*.md'`), então os números mudam um pouco quando os `.md` mudam.

## Para estudar

- Hinton, Vinyals e Dean, 2015, *Distilling the Knowledge in a Neural Network* (arXiv:1503.02531).
- Gu et al., 2023, *MiniLLM: Knowledge Distillation of Large Language Models* (arXiv:2306.08543): KL reversa.
- Muralidharan et al., 2024, *Compact Language Models via Pruning and Knowledge Distillation* (arXiv:2407.14679): Minitron.
- Sanh et al., 2019, *DistilBERT* (arXiv:1910.01108).
- Gemma Team, 2024, *Gemma 2: Improving Open Language Models at a Practical Size* (arXiv:2408.00118).
- DeepSeek-AI, 2025, *DeepSeek-R1* (arXiv:2501.12948): os modelos R1-Distill.
