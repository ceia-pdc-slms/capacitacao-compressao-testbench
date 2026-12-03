# Pruning 2/2 — estruturado e sparsity 2:4

Keyword da semana 11, por Wevton Santana.

- [Slides (PDF)](pruning-estruturado-e-sparsity-2-4.pdf): os 16 slides da apresentação.
- [Apresentação interativa](apresentacao-interativa.html): os mesmos slides em HTML, com notas de fala (tecla **N**) e um laboratório no slide 4, onde dá para editar 8 pesos e ver o que o 2:4 guarda.
- [Resumo interativo](resumo-interativo.html): uma página com os conceitos principais. Uma matriz podada de três jeitos (não estruturado, 2:4 e estruturado), a conta de memória por formato, as velocidades medidas, a comparação entre largura e profundidade no Minitron e a resposta para cada uma das nossas máquinas.

Para abrir os HTML, baixe o projeto e abra o arquivo no navegador, ou use o site do time.

## Pergunta da semana

Em qual das nossas três máquinas a esparsidade 2:4 daria ganho real, e em qual seria só economia de disco?

**Resposta:** ganho real com 2:4 só no DGX Spark, e só no prefill, com retreino e fora do nosso stack atual (o vLLM removeu o suporte). No Jetson, na prática, é no máximo economia de memória. Na Raspberry, nem economia de disco, porque o llama.cpp guarda os zeros. O que acelera nas três máquinas é o pruning estruturado com destilação.

## Leituras

- Mishra et al., *Accelerating Sparse Deep Neural Networks*, 2021. [arXiv:2104.08378](https://arxiv.org/abs/2104.08378)
- Qin, *Is 2:4 Sparsity Still Worth It?*, 2026. [arXiv:2610.28947](https://arxiv.org/abs/2610.28947)
- *SparseDecoding*, 2026. [arXiv:2610.12327](https://arxiv.org/abs/2610.12327)
- Muralidharan et al., *Compact Language Models via Pruning and Knowledge Distillation* (Minitron), 2024. [arXiv:2407.14679](https://arxiv.org/abs/2407.14679)
- Sreenivas et al., *LLM Pruning and Distillation in Practice: The Minitron Approach*, 2024. [arXiv:2408.11796](https://arxiv.org/abs/2408.11796)
- Mistral AI, *Ministral 3*, 2026, seção 3.1. [arXiv:2601.08584](https://arxiv.org/abs/2601.08584)
