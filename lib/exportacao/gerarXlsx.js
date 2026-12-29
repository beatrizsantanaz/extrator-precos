/**
 * Geração da planilha XLSX com os registros aprovados na conferência.
 *
 * Estrutura do arquivo — o entregável que o case pede, sem enfeite:
 *  - Aba "Preços": uma tabela única e padronizada — Código, Produto,
 *    Variação, Grade (a coluna de preço do documento, quando houver), Preço e
 *    Obs. A Obs sinaliza na própria linha o que merece atenção: preço que
 *    destoa das demais variações do produto, item duplicado com preços
 *    diferentes, valor marcado como suspeito na interpretação — e também os
 *    avisos do fornecedor que afetam o item (sai de linha, vigência de preço,
 *    validade de promoção). Cabeçalho congelado e filtro automático para
 *    facilitar a triagem.
 *  - Aba "Auditoria": todos os demais campos (código, página de origem,
 *    método de extração, preço original antes de correção, observações...).
 *
 * A visão em grade, espelhando o desenho do documento do fornecedor, fica no
 * exportado em PDF (gerarPdfExportacao.js) — na planilha ela viraria seções
 * repetidas de cabeçalho, que atrapalham filtros e fórmulas.
 *
 * DECISÃO ARQUITETURAL — aba de auditoria separada: o consumidor final da
 * planilha precisa de um formato limpo; já a rastreabilidade (de onde veio
 * cada número, quem extraiu, o que foi corrigido) é requisito de auditoria.
 * Separar as abas atende os dois públicos sem poluir o dado principal.
 *
 * TRATAMENTO DE PREÇOS: preços são células NUMÉRICAS com formato de moeda
 * brasileira — nunca texto — para que a planilha possa ser usada em cálculos.
 * Exceção deliberada: itens "sob consulta"/indisponíveis aprovados mantêm o
 * texto explicativo na célula, pois convertê-los em 0 geraria um preço falso.
 */

const ExcelJS = require('exceljs');

const FORMATO_MOEDA = '"R$" #,##0.00';

function rotuloSemPreco(registro) {
  if (registro.flags?.includes('sob_consulta')) return 'Sob consulta';
  if (registro.flags?.includes('indisponivel')) return 'Indisponível';
  if (registro.flags?.includes('descontinuado')) return 'Descontinuado';
  return 'Não informado';
}

// Observações que valem a coluna Obs da aba Preços, ao lado do valor, para o
// leitor não precisar abrir a Auditoria: alertas de preço suspeito e os
// avisos do fornecedor que afetam o item (sai de linha, vigência de preço,
// validade de promoção).
const OBS_RELEVANTES = [
  /^Preço sinalizado como suspeito/,
  /^Preço destoa/,
  /^Item aparece mais de uma vez/,
  /^Preço ausente/,
  /^Preço menor ou igual a zero/,
  /^Aviso do fornecedor/,
  /^Preço promocional/,
];

function observacoesRelevantes(registro) {
  return (registro.observacoes || []).filter((texto) =>
    OBS_RELEVANTES.some((padrao) => padrao.test(texto))
  );
}

function estilizarCabecalho(linha) {
  linha.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  linha.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  linha.alignment = { vertical: 'middle' };
  linha.height = 20;
}

/**
 * Gera o buffer do arquivo XLSX a partir dos registros aprovados.
 *
 * @param {Array} registros registros com status "aprovado".
 * @param {{nomeArquivo?: string}} metadados informações do documento de origem.
 * @returns {Promise<Buffer>}
 */
async function gerarXlsx(registros, metadados = {}) {
  // CONSISTÊNCIA COM O DOCUMENTO DE ORIGEM: as duas abas seguem a ordem do
  // documento — por página, preservando a sequência de extração dentro de
  // cada uma (sort estável). Quem confere a planilha contra o PDF original
  // percorre os dois na mesma ordem; páginas que seguem o mesmo modelo
  // produzem blocos idênticos de linhas. Campo vazio no documento (nome
  // omitido nas linhas de variação) fica vazio na planilha também.
  const ordenados = [...registros].sort((a, b) => (a.pagina || 0) - (b.pagina || 0));

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Extrator de Preços MVP';
  workbook.created = new Date();

  // --- Aba principal ------------------------------------------------------
  const abaPrecos = workbook.addWorksheet('Preços');
  abaPrecos.columns = [
    { header: 'Código', key: 'codigo', width: 12 },
    { header: 'Produto', key: 'produto', width: 35 },
    { header: 'Variação', key: 'variacao', width: 32 },
    { header: 'Grade', key: 'grade', width: 12 },
    { header: 'Preço', key: 'preco', width: 15 },
    { header: 'Obs', key: 'obs', width: 55 },
  ];
  estilizarCabecalho(abaPrecos.getRow(1));
  // Cabeçalho sempre visível ao rolar + filtros nas colunas.
  abaPrecos.views = [{ state: 'frozen', ySplit: 1 }];
  abaPrecos.autoFilter = 'A1:F1';

  for (const registro of ordenados) {
    const obs = observacoesRelevantes(registro).join(' | ');
    const linha = abaPrecos.addRow({
      codigo: registro.codigo || '',
      produto: registro.nome || '',
      variacao: registro.variacao || '',
      grade: registro.colunaPreco || '',
      preco: registro.preco !== null ? registro.preco : rotuloSemPreco(registro),
      obs,
    });
    if (registro.preco !== null) {
      linha.getCell('preco').numFmt = FORMATO_MOEDA;
    } else {
      linha.getCell('preco').font = { italic: true, color: { argb: 'FF8A6D1D' } };
    }
    if (obs) {
      linha.getCell('obs').font = { italic: true, color: { argb: 'FF8A6D1D' } };
      linha.getCell('obs').alignment = { wrapText: true };
    }
    // Gridline fina sob cada linha, para a leitura em blocos.
    for (let indice = 1; indice <= 6; indice++) {
      linha.getCell(indice).border = {
        bottom: { style: 'thin', color: { argb: 'FFE3E3E3' } },
      };
    }
  }

  // --- Aba de auditoria ---------------------------------------------------
  const abaAuditoria = workbook.addWorksheet('Auditoria');
  abaAuditoria.columns = [
    { header: 'Código', key: 'codigo', width: 14 },
    { header: 'Produto', key: 'produto', width: 45 },
    { header: 'Variação', key: 'variacao', width: 35 },
    { header: 'Coluna de preço', key: 'colunaPreco', width: 16 },
    { header: 'Preço aprovado', key: 'preco', width: 16 },
    { header: 'Preço como no documento', key: 'precoTexto', width: 22 },
    { header: 'Preço original (antes de correção)', key: 'precoOriginal', width: 26 },
    { header: 'Tipo', key: 'tipo', width: 12 },
    { header: 'Validade da promoção', key: 'validade', width: 20 },
    { header: 'Página de origem', key: 'pagina', width: 14 },
    { header: 'Método de extração', key: 'metodo', width: 18 },
    { header: 'Observações', key: 'observacoes', width: 70 },
  ];
  estilizarCabecalho(abaAuditoria.getRow(1));

  for (const registro of ordenados) {
    const linha = abaAuditoria.addRow({
      codigo: registro.codigo || '',
      produto: registro.nome || '',
      variacao: registro.variacao || '',
      colunaPreco: registro.colunaPreco || '',
      preco: registro.preco !== null ? registro.preco : rotuloSemPreco(registro),
      precoTexto: registro.precoTexto || '',
      precoOriginal: registro.precoOriginal !== null && registro.precoOriginal !== undefined
        ? registro.precoOriginal
        : '',
      tipo: registro.tipo || 'normal',
      validade: registro.validade || '',
      pagina: registro.pagina,
      metodo: registro.metodoExtracao,
      observacoes: (registro.observacoes || []).join(' | '),
    });
    if (registro.preco !== null) linha.getCell('preco').numFmt = FORMATO_MOEDA;
    if (typeof registro.precoOriginal === 'number') {
      linha.getCell('precoOriginal').numFmt = FORMATO_MOEDA;
    }
    linha.getCell('observacoes').alignment = { wrapText: true };
  }

  // Linha informativa de origem, para a trilha de auditoria da planilha.
  abaAuditoria.addRow({});
  const rodape = abaAuditoria.addRow({
    codigo: `Documento de origem: ${metadados.nomeArquivo || 'não informado'} — exportado em ${new Date().toLocaleString('pt-BR')}`,
  });
  rodape.font = { italic: true, size: 9, color: { argb: 'FF888888' } };

  return workbook.xlsx.writeBuffer();
}

module.exports = { gerarXlsx };
