/**
 * Reconstrução da grade original do documento a partir dos registros.
 *
 * O pipeline "derrete" a tabela do fornecedor em um registro por preço
 * (necessário para conferir, aprovar e auditar cada valor individualmente).
 * Na exportação fazemos o caminho inverso: os registros são re-pivotados
 * para o desenho do documento de origem — uma linha por item, uma coluna por
 * grade/coluna de preço (campo `colunaPreco` que a IA devolve separado da
 * variação exatamente para permitir esta reconstrução).
 *
 * A grade é montada POR PÁGINA: páginas que seguem o mesmo modelo produzem
 * seções idênticas, e seções com colunas diferentes (outro layout de tabela)
 * não se contaminam.
 */

const ROTULO_PADRAO = 'Preço';

/**
 * @param {Array} registros registros aprovados, em qualquer ordem.
 * @returns {Array<{pagina: number, colunas: string[], linhas: Array}>}
 *   seções por página, na ordem do documento. Cada linha tem codigo, nome,
 *   variacao, `celulas` (rótulo da coluna → registro) e as observações
 *   agregadas de todos os seus registros.
 */
function montarGrade(registros) {
  // Ordem do documento: por página, preservando a sequência de extração
  // dentro de cada página (sort estável do V8).
  const ordenados = [...registros].sort((a, b) => (a.pagina || 0) - (b.pagina || 0));

  const secoes = new Map();

  for (const registro of ordenados) {
    const pagina = registro.pagina || 0;
    if (!secoes.has(pagina)) {
      secoes.set(pagina, { pagina, colunas: [], linhas: [], indice: new Map() });
    }
    const secao = secoes.get(pagina);

    const rotulo = registro.colunaPreco || ROTULO_PADRAO;
    if (!secao.colunas.includes(rotulo)) secao.colunas.push(rotulo);

    // Identidade da linha na grade: código + nome + variação. No documento
    // real cada linha da tabela tem código próprio, então a chave é estável.
    const chave = [registro.codigo || '', registro.nome || '', registro.variacao || ''].join('|');
    let linha = secao.indice.get(chave);
    if (!linha) {
      linha = {
        codigo: registro.codigo,
        nome: registro.nome,
        variacao: registro.variacao,
        celulas: {},
        observacoes: [],
      };
      secao.indice.set(chave, linha);
      secao.linhas.push(linha);
    }

    // Dois registros na mesma célula não deveriam existir; se ocorrer,
    // mantemos o primeiro e preservamos o conflito nas observações.
    if (linha.celulas[rotulo]) {
      linha.observacoes.push(
        `Mais de um valor aprovado para a coluna "${rotulo}" — mantido o primeiro na grade.`
      );
    } else {
      linha.celulas[rotulo] = registro;
    }

    for (const observacao of registro.observacoes || []) {
      if (!linha.observacoes.includes(observacao)) linha.observacoes.push(observacao);
    }
  }

  return [...secoes.values()].map(({ indice, ...secao }) => secao);
}

/** Texto da célula quando não há valor numérico, espelhando o documento. */
function rotuloCelulaSemPreco(registro) {
  if (!registro) return '';
  if (registro.flags?.includes('sob_consulta')) return 'sob consulta';
  if (registro.flags?.includes('indisponivel')) return '—';
  if (registro.flags?.includes('descontinuado')) return 'descontinuado';
  return '—';
}

module.exports = { montarGrade, rotuloCelulaSemPreco, ROTULO_PADRAO };
