/**
 * Orquestração da interpretação semântica por IA.
 *
 * DECISÃO ARQUITETURAL — lotes de páginas com contexto encadeado:
 * processar o documento inteiro em UMA chamada seria o ideal para contexto,
 * mas esbarra nos limites de tokens de saída dos modelos gratuitos (tabelas
 * de preços geram muitos registros). Processar página a página multiplicaria
 * as chamadas (ruim para o limite de requisições da camada gratuita) e
 * perderia o vínculo entre páginas (tabelas continuadas, nomes omitidos).
 *
 * A solução intermediária: lotes de N páginas (IA_PAGINAS_POR_CHAMADA,
 * padrão 2), onde cada lote devolve um "contexto" (último produto em aberto,
 * colunas da tabela, avisos do fornecedor) que alimenta o lote seguinte.
 * Isso preserva a continuidade com o mínimo de chamadas.
 */

const { montarPrompt } = require('./prompt');
const { chamarIa } = require('./provedores');
const { validarRespostaIa } = require('./validarRespostaIa');

/**
 * Estrutura os dados extraídos de todas as páginas em registros padronizados.
 *
 * @param {Array} paginas páginas analisadas, cada uma com `numero`, `tipo`,
 *   `linhas` (texto extraído ou OCR) e opcionalmente `avisoOcr`.
 * @param {(mensagem: string) => void} aoProgresso callback para reportar o
 *   andamento ao usuário (streaming na rota de API).
 * @returns {Promise<Array>} registros brutos (antes das regras de validação).
 */
async function estruturarComIa(paginas, aoProgresso = () => {}) {
  const paginasComConteudo = paginas.filter((pagina) => pagina.linhas.length > 0);
  if (paginasComConteudo.length === 0) {
    throw new Error('Nenhum texto foi extraído do PDF. Verifique se o arquivo não está vazio ou corrompido.');
  }

  const tamanhoLote = Math.max(1, parseInt(process.env.IA_PAGINAS_POR_CHAMADA || '2', 10) || 2);

  const lotes = [];
  for (let i = 0; i < paginasComConteudo.length; i += tamanhoLote) {
    lotes.push(paginasComConteudo.slice(i, i + tamanhoLote));
  }

  const registros = [];
  let contexto = null;

  for (let indice = 0; indice < lotes.length; indice++) {
    const lote = lotes[indice];
    const numerosPaginas = lote.map((pagina) => pagina.numero);
    aoProgresso(
      `Interpretando página${numerosPaginas.length > 1 ? 's' : ''} ${numerosPaginas.join(', ')} com IA (lote ${indice + 1} de ${lotes.length})`
    );

    const prompt = montarPrompt(lote, contexto);
    const textoResposta = await chamarIa(prompt);
    const resultado = validarRespostaIa(textoResposta, numerosPaginas);

    // Anota o método de extração em cada registro, para rastreabilidade na
    // conferência: quem revisa sabe se o dado veio de texto nativo ou de OCR.
    const tiposPorPagina = new Map(lote.map((pagina) => [pagina.numero, pagina.tipo]));
    for (const registro of resultado.registros) {
      registro.metodoExtracao =
        tiposPorPagina.get(registro.pagina) === 'digitalizada' ? 'ocr+ia' : 'texto+ia';
    }

    registros.push(...resultado.registros);
    contexto = resultado.contexto;
  }

  return registros;
}

module.exports = { estruturarComIa };
