# Extrator de Tabelas de Preços (MVP)

MVP funcional para automatizar a extração de tabelas de preços de fornecedores em PDF — com layouts variados e páginas digitalizadas — mantendo a **conferência humana** antes da disponibilização dos dados e permitindo a exportação dos registros aprovados para XLSX ou PDF.

Fluxo completo: **upload do PDF → análise página a página → extração convencional ou OCR → interpretação semântica por IA → regras de validação → conferência humana página a página (editar/aprovar/rejeitar) → exportação XLSX ou PDF**.

## Stack

| Camada | Ferramenta | Papel |
|---|---|---|
| Frontend + Backend | **Next.js 15** (JavaScript puro, Pages Router + rotas de API) | Interface de conferência e pipeline no servidor |
| Estilização | **CSS puro** (pasta `styles/`, sem frameworks) | Interface responsiva em pt-BR |
| Extração de texto | **pdfjs-dist** (Mozilla) | Texto com posições (x, y) para reconstruir tabelas |
| OCR | **Tesseract** (tesseract.js) + **@napi-rs/canvas** | Páginas digitalizadas → imagem → texto |
| IA | **Google Gemini (camada gratuita)** | Interpretação semântica e estruturação em JSON |
| Planilha | **ExcelJS** | Geração do XLSX com abas de preços e auditoria |
| Relatório | **pdfkit** | Exportação alternativa dos aprovados em PDF |

Todas as ferramentas são gratuitas/open source. **Não há fallback automático para APIs pagas** e nenhuma credencial é exposta ao frontend.

## Instalação e execução

Pré-requisitos: Node.js 18.18+ (testado com Node 22).

```bash
npm install

# Configuração
cp .env.example .env
# edite o .env e preencha a GEMINI_API_KEY (chave gratuita em https://aistudio.google.com/apikey)

# Executar em desenvolvimento
npm run dev
# abra http://localhost:3000
```

Observação: na primeira página digitalizada processada, o Tesseract baixa o modelo de idioma português (~15 MB) e o guarda em `.cache-tesseract/` — as execuções seguintes são offline.

## Arquitetura

```
pages/
  _app.js                # Raiz da aplicação: importa as folhas de estilo
  index.js               # Página única: upload → progresso → conferência
  api/processar.js       # Pipeline completo, com progresso em streaming NDJSON
  api/exportar.js        # Gera o arquivo dos aprovados (XLSX ou PDF)
components/              # AreaUpload, EtapasProcessamento, PainelConferencia,
                         # Indicadores, TabelaRegistros
styles/                  # CSS puro, uma folha por tela (globals, upload,
                         # processamento, conferencia)
lib/
  extracao/analisarPdf.js   # pdfjs: classifica páginas e reconstrói linhas/colunas
  extracao/ocr.js           # renderização em imagem + Tesseract
  ia/prompt.js              # instruções e contrato JSON do modelo
  ia/provedores.js          # chamada ao Gemini, retry e limites da camada gratuita
  ia/validarRespostaIa.js   # validação estrutural da resposta do modelo
  ia/estruturar.js          # lotes de páginas com contexto encadeado
  validacao/validarRegistros.js  # regras de negócio e inconsistências
  exportacao/gerarXlsx.js   # ExcelJS: abas "Preços" e "Auditoria"
  exportacao/gerarPdfExportacao.js  # pdfkit: relatório dos aprovados em PDF
```

As responsabilidades de **extração, OCR, IA, validação e exportação** são módulos independentes: cada um pode ser testado, trocado ou evoluído isoladamente (ex.: trocar Tesseract por IA multimodal sem tocar na validação).

### Pipeline híbrido de processamento

1. **Análise página a página** (`analisarPdf`): cada página é classificada como *textual* (camada de texto utilizável) ou *digitalizada* (imagem).
2. **Extração convencional** nas páginas textuais: o pdfjs fornece cada fragmento de texto com posição; as colunas da tabela são detectadas pelas posições X recorrentes e cada linha é montada como uma grade de células separadas por `|` — **células vazias são preservadas**, mantendo o alinhamento vertical (essencial em tabelas com nome omitido e matrizes de preço). Páginas sem estrutura tabular caem num modo simples por espaçamento.
3. **OCR** nas páginas digitalizadas: a página é renderizada em PNG e o Tesseract (português) extrai o texto. A confiança do OCR é registrada; abaixo de 60%, o lote segue com aviso.
4. **Interpretação por IA**: as linhas extraídas vão ao modelo em **lotes de páginas com contexto encadeado** — cada lote devolve o "estado" da tabela (colunas, avisos do fornecedor) que alimenta o lote seguinte, resolvendo tabelas que continuam entre páginas com o mínimo de chamadas à camada gratuita. A extração preserva **células vazias** no alinhamento das colunas, o que permite à IA mapear corretamente tabelas em matriz (várias colunas de preço, ex.: Grade 1/2/3) e linhas sem nome de produto. **Nomes omitidos não são deduzidos**: a linha fica sem nome, espelhando o documento — a propagação automática foi testada e removida porque herdava o produto errado em tabelas com blocos; o vínculo é decisão do revisor, com o PDF ao lado.
5. **Validação estrutural** da resposta (JSON malformado, tipos errados, páginas alucinadas) e **regras de negócio** (abaixo).
6. **Conferência humana**: nenhum registro nasce aprovado.

## Decisões arquiteturais e premissas

| Decisão | Justificativa | Limitações | Evolução em produção |
|---|---|---|---|
| **Sem autenticação** | O MVP valida a viabilidade de extração + conferência + exportação; controle de acesso não altera essa hipótese. | Qualquer pessoa com acesso à URL usa a ferramenta. Uso apenas local/demonstração. | Autenticação, autorização por papel (quem confere × quem administra) e registro de quem aprovou cada preço. |
| **Sem banco de dados** | O protótipo não precisa de persistência: o estado vive no navegador durante a sessão de conferência. Evita infraestrutura que não contribui para a validação. | Recarregar a página perde a conferência em andamento; não há histórico. | Persistir documentos, versionamento de tabelas de preços por fornecedor/vigência, trilha de auditoria de aprovações. |
| **Upload manual** | O canal de recebimento (e-mail? portal? pasta?) não foi identificado no discovery; integrar agora seria aposta com alto risco de retrabalho. | Operador precisa baixar o PDF e subir na ferramenta. | Conector com o canal real (caixa de e-mail monitorada, API do fornecedor, pasta vigiada) alimentando uma fila de processamento. |
| **Arquitetura simples e modular (um app Next.js)** | Um único processo com rotas de API elimina orquestração, filas e deploys múltiplos — suficiente para validar a solução e fácil de demonstrar. Os módulos de `lib/` já separam as responsabilidades que um sistema maior exigiria. | Processamento síncrono à requisição; não escala para alto volume simultâneo. | Fila de processamento assíncrona (ex.: worker separado), armazenamento de arquivos dedicado e observabilidade. |
| **Extração híbrida (pdfjs + OCR + IA) em vez de "IA para tudo"** | Texto nativo extraído deterministicamente não erra leitura e não consome tokens; o OCR local é ilimitado; a IA fica só com o que ela faz de único: interpretação semântica (variações, continuações, erratas). Enviar imagens de todas as páginas ao modelo multiplicaria custo, latência e alucinações. | Heurística de colunas por espaçamento pode exigir ajuste em layouts muito incomuns. | IA multimodal como *segundo* passo apenas para páginas em que o OCR tenha confiança baixa. |
| **Modelo gratuito (camada gratuita do Gemini)** | Antes de assumir custo recorrente, é preciso provar que a extração funciona no documento real. A camada gratuita impõe os limites certos para dimensionar o custo futuro. | Limites de requisições/minuto (tratados com lotes + retry); o conteúdo do documento é enviado ao serviço do Google. | Avaliar modelo pago com SLA após a validação, com métricas de acurácia colhidas na própria conferência; a troca de provedor fica isolada em `lib/ia/provedores.js`. |
| **Conferência humana obrigatória** | Preço alimenta decisão comercial: um zero a menos vira venda com prejuízo; um a mais, cliente perdido. IA erra de forma confiante — o custo do erro é alto demais para automação sem supervisão nesta fase. | Conferir é trabalho manual (mitigado pela aprovação em lote dos registros sem inconsistência). | Com histórico de acurácia por fornecedor, aprovar automaticamente apenas faixas de confiança comprovadas, mantendo amostragem humana. |
| **Validação de dados em camada própria** | Critérios objetivos e auditáveis, fora do prompt: preço ausente/≤ 0; divergência de ordem de grandeza vs. mediana das variações do mesmo produto (razão ≥ 10x, mínimo de 3 variações); duplicidade com preços divergentes; flags da IA (`preco_suspeito`, `sob_consulta`, `indisponivel`, `descontinuado`); correção sem correspondente. Nada é corrigido automaticamente — tudo vira destaque para o revisor. | Limiares fixos (10x) podem gerar falso negativo em catálogos com dispersão natural extrema. | Limiar por categoria/fornecedor e comparação com a tabela anterior do mesmo fornecedor (variação % entre vigências). |
| **Rastreabilidade por registro** | Cada registro carrega página de origem, método (`texto+ia` / `ocr+ia`), preço como escrito no documento e, em erratas, o valor original (`precoOriginal`). Sem isso, a conferência não consegue auditar contra o PDF, e um erro no cadastro seria ininvestigável. | — | Trilha completa: quem aprovou, quando, valor antes/depois da edição manual. |
| **Segurança do MVP** | Upload validado pela assinatura binária `%PDF` (não pela extensão), tamanho limitado por env, arquivo temporário com nome aleatório **apagado ao final** do processamento (sucesso ou falha); chaves só em `.env` no servidor; `.env` fora do versionamento. | O conteúdo do PDF é enviado ao serviço do Gemini — sai da máquina; atenção com documentos sensíveis. | Criptografia em repouso, política de retenção, DLP/termos de uso do provedor, rede privada. |
| **Tratamento de erros sem simulação** | OCR, IA e camada gratuita falham de verdade: HTTP 429 recebe retry com espera (respeitando o `retryDelay` da API), 5xx recebe retry exponencial, 4xx falha imediato; resposta de IA que não é JSON válido interrompe o lote com mensagem clara. **Nunca** se inventa resultado em caso de falha. | Falha num lote interrompe o processamento (sem reaproveitamento parcial). | Reprocessamento por lote/página e fila com retry persistente. |

### Premissas adotadas

- Preço-base **sem** impostos, descontos ou acréscimos — nenhum ajuste comercial é aplicado automaticamente (os avisos do fornecedor sobre impostos são preservados como observação).
- Erratas do fornecedor são aplicadas ao registro original **preservando o valor anterior** para auditoria, e o registro segue para conferência — a palavra final é humana.
- "Sob consulta", "indisponível" e "descontinuado" **nunca** viram preço 0: o registro vai para conferência com a marcação e, se aprovado, é exportado com o rótulo textual.
- A aprovação em lote cobre apenas registros **sem inconsistências**; registros destacados exigem decisão individual.

## Interface de conferência

- Upload com arrastar e soltar, validação e etapas do processamento em tempo real (streaming NDJSON).
- Tela de conferência com o **PDF original à esquerda** (clicar na página de um registro navega o visualizador) e os **dados extraídos à direita**.
- Indicadores clicáveis (extraídos, pendentes, inconsistentes, aprovados, rejeitados) que funcionam como filtro.
- Tabela editável (código, produto, variação, grade/coluna de preço, preço) com destaque visual para inconsistências e suas causas.
- Aprovar/rejeitar individual e **aprovação em lote** dos válidos.
- Conferência **página a página**: abas de página (com contagem de pendências) filtram a tabela e navegam o visualizador do PDF em conjunto; a aprovação em lote respeita a página selecionada.
- Exportação em dois formatos, cada um com seu público:
  - **XLSX** — o entregável pedido pelo case: aba **Preços**, uma tabela única e padronizada com Código, Produto, Variação, Grade (a coluna de preço do documento, quando houver), Preço em células numéricas e **Obs** sinalizando na própria linha os preços suspeitos (valor que destoa das demais variações, duplicados com preços diferentes); cabeçalho congelado e filtro automático. E aba **Auditoria** com a rastreabilidade completa (página, método de extração, preço original antes de correção, todas as observações).
  - **PDF** — a peça para imprimir/enviar ao cliente: re-pivota os registros no **formato de grade do documento de origem** (uma linha por item, uma coluna por grade, seções por página, cabeçalho preenchido e zebra), sem as notas internas de auditoria. A IA devolve a descrição da linha (`variacao`) separada do rótulo da coluna (`colunaPreco`), o que permite remontar a grade; células vazias no original saem vazias, e "sob consulta" aparece como texto, nunca como 0.

## Testes realizados

Como o PDF original do case não acompanha o repositório, os testes de desenvolvimento usaram um documento sintético equivalente com **todas as particularidades** descritas: variações de material/grade, nomes omitidos nas linhas subsequentes, tabela continuando entre páginas, dois layouts de tabela, preço suspeito (R$ 45,00 em produto de ~R$ 4.500), errata corrigindo preço de página anterior, promoções com validade, produto descontinuado, variação indisponível, "sob consulta" e **última página inteiramente digitalizada** (imagem com ruído e rotação, sem camada de texto). O pipeline não possui nenhuma regra específica para esses produtos.

Resultados com esse documento:

- **Extração convencional**: as 3 páginas textuais tiveram linhas e colunas reconstruídas corretamente (separador `|` entre colunas).
- **Detecção de página digitalizada**: página 4 classificada como digitalizada; OCR com confiança de 94%, todos os códigos, variações e preços legíveis.
- **Fluxo HTTP completo** (upload → streaming de etapas → estruturação → validação → exportação): verificado de ponta a ponta; a planilha exportada abre com as duas abas e preços numéricos.
- **Regras de validação** (testes unitários manuais): conversão de preço em formato brasileiro, descarte de ruído, correção de página alucinada pela IA, errata aplicada preservando `precoOriginal`, outlier 45 vs. mediana detectado, "sob consulta" mantido como `null` (não 0) e exportado como texto, correção órfã marcada como inconsistente, JSON irrecuperável interrompendo o lote.
- **Caminhos de erro**: arquivo não-PDF rejeitado pela assinatura binária; provedor de IA indisponível interrompe com mensagem clara e sem resultados simulados.

O fluxo também foi exercitado de ponta a ponta com a **API real do Gemini** (camada gratuita): tabelas em matriz com os preços mapeados às grades corretas, linhas sem nome mantidas sem nome, seção de correções interpretada (errata aplicada ao item certo com o valor original preservado; avisos anexados somente à variação citada) e exportações conferidas contra o documento de origem.

### Inconsistências identificadas nos testes de desenvolvimento

Com o documento sintético, a conferência destacou corretamente:

- O preço suspeito (R$ 45,00 em produto cuja mediana das variações era ~R$ 4.300): marcado como inconsistente, valor **não** alterado.
- A errata do fornecedor: preço corrigido aplicado ao registro original (R$ 3.350,00 → R$ 3.550,00) com o valor anterior preservado para auditoria e o registro em destaque para confirmação.
- Itens "sob consulta": pendentes, sem valor numérico (nunca 0).
- Variação indisponível e produto descontinuado: pendentes com a marcação correspondente.
- Promoções: assinaladas com a validade informada pelo fornecedor.

## Limitações conhecidas

- Sem persistência: recarregar a página durante a conferência perde o progresso da sessão.
- A qualidade da estruturação depende do modelo configurado em `GEMINI_MODELO`; verifique a disponibilidade atual da camada gratuita.
- A camada gratuita do Gemini limita requisições por minuto: documentos longos podem levar mais tempo (retry com espera) — ajuste `IA_PAGINAS_POR_CHAMADA` conforme o caso.
- OCR de scans muito degradados pode exigir revisão maior; a confiança baixa é sinalizada nas observações do lote.
- O visualizador de PDF usa o leitor nativo do navegador (testado em navegadores baseados em Chromium).
