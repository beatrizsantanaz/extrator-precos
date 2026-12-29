/**
 * Construção do prompt de interpretação semântica.
 *
 * DECISÃO ARQUITETURAL: o prompt é a peça mais sensível do pipeline. As
 * instruções foram escritas para que o modelo atue apenas como INTÉRPRETE do
 * texto extraído — nunca como fonte de dados. Regras importantes:
 *
 *  - "Não invente": o modelo é proibido de criar produtos, códigos ou preços
 *    que não estejam no texto. Preço ilegível => null + flag.
 *  - "Não corrija": preços estranhos são apenas SINALIZADOS (flag
 *    preco_suspeito); a decisão é da conferência humana.
 *  - "Não deduza nomes": linha sem nome de produto fica com nome null. A
 *    propagação automática do "produto anterior" foi testada e REMOVIDA:
 *    em tabelas reais com blocos de produtos, o modelo herdava o nome do
 *    bloco errado — pior que nenhum nome. A linha deve espelhar o documento;
 *    quem liga a linha ao produto é o revisor, com o PDF ao lado.
 *  - Tabelas em matriz: linhas com várias colunas de preço (Grade 1/2/3)
 *    geram um registro por preço, mapeado pela posição da coluna — a
 *    extração preserva células vazias justamente para esse mapeamento.
 *  - Contexto encadeado: tabelas continuam entre páginas. Como processamos o
 *    documento em lotes de páginas (para caber nos limites da camada
 *    gratuita), cada lote recebe o "contexto" devolvido pelo anterior
 *    (colunas da tabela corrente, avisos vigentes) e devolve o seu.
 */

/**
 * Descrição do formato JSON esperado. Mantida como texto no prompt (e
 * validada depois em `validarRespostaIa.js`) em vez de usar o schema
 * proprietário do provedor: o contrato fica legível no código e independe
 * do serviço de IA utilizado.
 */
const FORMATO_RESPOSTA = `{
  "registros": [
    {
      "codigo": "string ou null — código do produto exatamente como no documento; null se a linha não traz código",
      "nome": "string ou null — nome do produto EXATAMENTE como aparece na linha; null se a linha não traz nome",
      "variacao": "string ou null — descrição da LINHA: cor, material, tamanho, configuração, medidas etc. NUNCA inclua aqui o rótulo da coluna de preço",
      "colunaPreco": "string ou null — rótulo da COLUNA de preço de onde o valor veio (ex.: 'Grade 2'); null quando a tabela tem uma única coluna de preço",
      "preco": "number ou null — preço em reais SEM impostos/descontos; null se ausente, ilegível ou sob consulta",
      "precoTexto": "string ou null — o preço exatamente como escrito no documento (ex.: 'R$ 1.234,56', 'sob consulta')",
      "pagina": "number — página onde a linha aparece",
      "tipo": "'normal' | 'promocao' | 'correcao' | 'aviso'",
      "validade": "string ou null — vigência de promoção, se informada (ex.: 'até 31/01/2026')",
      "flags": "array — qualquer combinação de: 'sob_consulta', 'indisponivel', 'descontinuado', 'preco_suspeito', 'dado_incompleto'",
      "observacao": "string ou null — notas relevantes do documento sobre esta linha; em registros tipo 'correcao' ou 'aviso' é OBRIGATÓRIO e deve conter a frase completa como está no documento"
    }
  ],
  "contexto": {
    "colunasTabela": "string ou null — descrição das colunas da tabela em aberto, caso ela continue na próxima página",
    "avisosFornecedor": "string ou null — avisos gerais que afetem páginas seguintes"
  }
}`;

const INSTRUCOES = `Você é um assistente de extração de dados de tabelas de preços de fornecedores.
Receberá o texto extraído de páginas de um PDF. O caractere "|" separa as colunas da tabela
original, e o alinhamento das colunas foi preservado: uma célula vazia aparece como espaço em
branco entre dois "|". NUNCA desloque um valor para outra coluna — conte as posições a partir
do cabeçalho da tabela para saber a que coluna cada valor pertence.

Estruture CADA preço encontrado, seguindo rigorosamente as regras:

1. NUNCA invente informações. Use apenas o que está no texto. Se um dado estiver ausente ou ilegível, use null e adicione a flag "dado_incompleto".
2. NUNCA corrija preços por conta própria. Preço que pareça errado (ex.: ordem de grandeza destoante das demais variações do mesmo produto, zeros a mais/a menos) deve ser mantido como está, com a flag "preco_suspeito".
3. "nome" e "codigo" espelham SOMENTE a própria linha. Linha sem nome: nome = null. Linha sem código: codigo = null. NÃO complete com o que aparece em outras linhas ou páginas, NÃO deduza o nome a partir do código (mesmo que o código se repita em várias linhas e o nome seja óbvio) e NÃO use conhecimento prévio — o documento ficará lado a lado com os dados na conferência humana, e cada linha deve espelhar exatamente o documento.
4. Tabela em matriz (várias colunas de preço, ex.: "Grade 1 | Grade 2 | Grade 3"): crie um registro POR PREÇO presente na linha, com "variacao" = descrição da linha (ex.: "3 lugares") e "colunaPreco" = rótulo da coluna (ex.: "Grade 2"), SEPARADOS. Se a linha tem 3 preços, são EXATAMENTE 3 registros — nem mais, nem menos. Célula de preço vazia NÃO gera registro (a combinação não existe no catálogo). Se os rótulos das colunas não estiverem legíveis na página (comum em OCR), use os rótulos de "contexto.colunasTabela" na mesma ordem; se ainda assim forem desconhecidos, preencha "colunaPreco" com a posição ("coluna 1", "coluna 2"...) e adicione a flag "dado_incompleto" — NUNCA deixe dois registros da mesma linha com "colunaPreco" igual ou null. Esses campos separados permitem reconstruir a tabela original em grade na exportação.
5. Tabelas podem continuar de uma página para outra: use o campo "contexto" recebido para entender colunas e avisos vigentes.
6. Preço "sob consulta": preco = null, flag "sob_consulta". NUNCA converta em 0.
7. Produto/variação indisponível: flag "indisponivel". Descontinuado: flag "descontinuado".
8. Promoções com validade: tipo = "promocao" e preencha "validade". O preço informado é o promocional. Preço anterior riscado/substituído impresso ao lado do atual (ex.: "R$ 1.650,00  R$ 1.390,00" na mesma linha, geralmente com asterisco de promoção): é UMA só oferta — crie UM ÚNICO registro com o preço ATUAL (o que está em vigor) e cite o anterior em "observacao" (ex.: "preço anterior no documento: R$ 1.650,00"). NUNCA crie um registro separado para o preço antigo riscado.
9. Seções de erratas/correções (títulos como "Errata", "Correções", "Correções desta edição" e variações) listam itens que se referem a produtos de OUTRAS páginas, normalmente identificados por código e material/variação (ex.: "Poltrona X (CAM-01), couro: R$ 7.940,00"). Quando a correção informa um preço que SUBSTITUI o impresso: crie um registro com tipo = "correcao", o codigo, o material/variação citado em "variacao", o preço CORRIGIDO em "preco" e o texto completo em "observacao". Não altere o registro original.
10. Itens dessas seções (ou avisos avulsos) que NÃO substituem o preço impresso — ex.: produto que sai de linha em data futura, preço que voltará a valer depois de uma data, condições de pedido — viram tipo = "aviso": codigo/nome do produto citado e preco = null. Preencha SEMPRE "variacao" com o material/variação citado no aviso (ex.: "Freijó", "Travertino") — é por ele que o aviso é ligado à LINHA certa do produto; um aviso sem variação seria anexado à variação errada. Em "observacao", copie a FRASE COMPLETA do aviso como está no documento (datas e valores incluídos) — ela será anexada ao item correspondente na conferência e no arquivo exportado, e nada dela pode se perder.
11. NÃO aplique impostos, descontos ou acréscimos ao preço.
12. Ignore cabeçalhos, rodapés e numeração de página. Não crie registros para linhas que não sejam itens de preço, correções ou avisos.
13. Avisos gerais do fornecedor que afetem a interpretação (ex.: "preços válidos até...") vão em "contexto.avisosFornecedor".

Responda APENAS com JSON válido, sem markdown, exatamente neste formato:
`;

/**
 * Monta o prompt de um lote de páginas.
 *
 * @param {Array<{numero:number, tipo:string, linhas:string[], avisoOcr?:string}>} paginasDoLote
 * @param {object|null} contextoAnterior contexto devolvido pelo lote anterior.
 * @returns {string}
 */
function montarPrompt(paginasDoLote, contextoAnterior) {
  const blocos = paginasDoLote.map((pagina) => {
    const origem =
      pagina.tipo === 'digitalizada'
        ? `página digitalizada, texto obtido por OCR${pagina.avisoOcr ? ` (${pagina.avisoOcr})` : ''} — pode conter erros de reconhecimento`
        : 'página com texto nativo';
    return `=== PÁGINA ${pagina.numero} (${origem}) ===\n${pagina.linhas.join('\n')}`;
  });

  const contexto = contextoAnterior
    ? `Contexto das páginas anteriores (use para continuidade de tabelas e nomes omitidos):\n${JSON.stringify(contextoAnterior)}\n\n`
    : '';

  return `${INSTRUCOES}${FORMATO_RESPOSTA}\n\n${contexto}${blocos.join('\n\n')}`;
}

module.exports = { montarPrompt };
