# FlashAttention e GEMM de baixa precisão

A apresentação em PDF está no arquivo [flashattention-e-gemm.pdf](flashattention-e-gemm.pdf).

Na pasta [`html_com_lab`](html_com_lab/), está a versão interativa em HTML. Para acessá-la, baixe o projeto e abra `html_com_lab/index.html` no navegador.

Essa versão inclui um **laboratório de kernels** (`html_com_lab/laboratorio.html`, também acessível pela capa e pelo encerramento), com três simulações animadas do caminho entre a memória global e o chip: a atenção em tiles do FlashAttention, os pesos de 4 bits até o resultado no MARLIN e a passagem do W4A4 ao W4A8KV4 no QServe.
