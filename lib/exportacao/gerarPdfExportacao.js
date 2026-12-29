/**
 * Exportação dos registros aprovados em PDF (pdfkit) — NO FORMATO DO
 * DOCUMENTO DE ORIGEM.
 *
 * Em vez de uma lista com um preço por linha, a tabela é re-pivotada para a
 * grade original (ver montarGrade.js): uma linha por item, uma coluna por
 * grade/coluna de preço, seções separadas por página do documento. E o visual
 * também segue o do documento/planilha: faixa de cabeçalho preenchida com
 * texto branco, linhas zebradas e separadores horizontais entre as linhas —
 * quem compara o exportado com o PDF do fornecedor enxerga o mesmo desenho.
 *
 * ESTE PDF É A PEÇA PARA O CLIENTE (impressão/envio). Por isso as notas
 * internas de processamento e auditoria NÃO aparecem aqui — preço corrigido
 * com valor original, "sob consulta não convertido", preço suspeito etc.
 * ficam na aba Auditoria do XLSX. Só entram no PDF as observações que
 * interessam a quem recebe a tabela: avisos do fornecedor (sai de linha,
 * vigência de preço) e validade de promoções.
 * Células sem valor espelham o documento: "—" para indisponível, "sob
 * consulta" quando for o caso — nunca zero.
 */

const PDFDocument = require('pdfkit');
const { montarGrade, rotuloCelulaSemPreco } = require('./montarGrade');

const MARGEM = 50;
const LARGURA_UTIL = 495; // A4 (595pt) menos margens
const FIM_PAGINA = 780;

// Colunas fixas de identificação; o restante da largura é dividido entre as
// colunas de preço da seção.
const LARGURA_CODIGO = 52;
const LARGURA_PRODUTO = 105;
const LARGURA_VARIACAO = 98;
const INICIO_PRECOS = MARGEM + LARGURA_CODIGO + LARGURA_PRODUTO + LARGURA_VARIACAO;

// Espaçamento interno das células (o "respiro" que dá cara de planilha).
const PADDING_X = 6;
const PADDING_Y = 5;

// Paleta inspirada no documento de origem: cabeçalho verde-escuro com texto
// branco, zebra suave e separadores discretos.
const COR_CABECALHO = '#1d5c4b';
const COR_ZEBRA = '#f3f7f5';
const COR_BORDA = '#d9d9d9';
const COR_TITULO = '#1d5c4b';
const COR_AVISO = '#8a6d1d';

function formatarPreco(valor) {
  return `${valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Só estas observações são relevantes para o cliente final; o restante é
// trilha de auditoria e fica no XLSX (aba Auditoria).
const OBSERVACOES_PARA_CLIENTE = [/^Aviso do fornecedor/, /^Preço promocional/];

function observacoesVisiveis(observacoes) {
  return observacoes.filter((texto) =>
    OBSERVACOES_PARA_CLIENTE.some((padrao) => padrao.test(texto))
  );
}

/** Desenha o título da seção + a faixa de cabeçalho da tabela; devolve o novo y. */
function cabecalhoSecao(doc, y, secao, larguraPreco) {
  doc
    .fontSize(9)
    .font('Helvetica-Bold')
    .fillColor(COR_TITULO)
    .text(`Página ${secao.pagina} do documento original`, MARGEM, y);
  y += 16;

  // Faixa preenchida com os rótulos em branco, como no documento de origem.
  const ALTURA_CABECALHO = 18;
  doc.rect(MARGEM, y, LARGURA_UTIL, ALTURA_CABECALHO).fill(COR_CABECALHO);
  doc.fillColor('#ffffff').fontSize(7.5).font('Helvetica-Bold');
  const yTexto = y + (ALTURA_CABECALHO - 8) / 2;
  doc.text('Código', MARGEM + PADDING_X, yTexto, { width: LARGURA_CODIGO - PADDING_X * 2 });
  doc.text('Produto', MARGEM + LARGURA_CODIGO + PADDING_X, yTexto, {
    width: LARGURA_PRODUTO - PADDING_X * 2,
  });
  doc.text('Variação', MARGEM + LARGURA_CODIGO + LARGURA_PRODUTO + PADDING_X, yTexto, {
    width: LARGURA_VARIACAO - PADDING_X * 2,
  });
  secao.colunas.forEach((rotulo, indice) => {
    doc.text(rotulo, INICIO_PRECOS + indice * larguraPreco, yTexto, {
      width: larguraPreco - PADDING_X,
      align: 'right',
    });
  });
  doc.fillColor('#000000').font('Helvetica');
  return y + ALTURA_CABECALHO;
}

/**
 * Gera o buffer do PDF a partir dos registros aprovados.
 *
 * @param {Array} registros registros com status "aprovado".
 * @param {{nomeArquivo?: string}} metadados informações do documento de origem.
 * @returns {Promise<Buffer>}
 */
function gerarPdfExportacao(registros, metadados = {}) {
  const secoes = montarGrade(registros);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true });
    const pedacos = [];
    doc.on('data', (pedaco) => pedacos.push(pedaco));
    doc.on('end', () => resolve(Buffer.concat(pedacos)));
    doc.on('error', reject);

    doc.fontSize(15).font('Helvetica-Bold').text('Preços aprovados na conferência', MARGEM, 45);
    doc
      .fontSize(8)
      .font('Helvetica')
      .fillColor('#666666')
      .text(
        `Documento de origem: ${metadados.nomeArquivo || 'não informado'} · Exportado em ${new Date().toLocaleString('pt-BR')} · ${registros.length} registro(s)`,
        MARGEM,
        66
      )
      .fillColor('#000000');

    let y = 90;

    for (const secao of secoes) {
      const larguraPreco = (LARGURA_UTIL - (INICIO_PRECOS - MARGEM)) / secao.colunas.length;

      if (y + 70 > FIM_PAGINA) {
        doc.addPage();
        y = 50;
      }
      y = cabecalhoSecao(doc, y, secao, larguraPreco);

      let zebra = false;
      for (const linha of secao.linhas) {
        // Mede tudo ANTES de desenhar: a faixa de fundo precisa cobrir a
        // linha inteira (inclusive as observações), então a altura total é
        // calculada primeiro.
        doc.fontSize(7.5).font('Helvetica');
        const alturaNome = doc.heightOfString(linha.nome || ' ', {
          width: LARGURA_PRODUTO - PADDING_X * 2,
        });
        const alturaVariacao = doc.heightOfString(linha.variacao || ' ', {
          width: LARGURA_VARIACAO - PADDING_X * 2,
        });
        const alturaConteudo = Math.max(alturaNome, alturaVariacao, 9);

        const observacoes = observacoesVisiveis(linha.observacoes).join('  •  ');
        let alturaObs = 0;
        if (observacoes) {
          doc.fontSize(7).font('Helvetica-Oblique');
          alturaObs =
            doc.heightOfString(observacoes, {
              width: LARGURA_UTIL - LARGURA_CODIGO - PADDING_X * 2,
            }) + 3;
          doc.fontSize(7.5).font('Helvetica');
        }

        const alturaLinha = PADDING_Y + alturaConteudo + alturaObs + PADDING_Y;

        if (y + alturaLinha > FIM_PAGINA) {
          doc.addPage();
          y = cabecalhoSecao(doc, 50, secao, larguraPreco);
          zebra = false;
        }

        // Fundo zebrado alternado, como numa planilha.
        if (zebra) {
          doc.rect(MARGEM, y, LARGURA_UTIL, alturaLinha).fill(COR_ZEBRA);
          doc.fillColor('#000000');
        }
        zebra = !zebra;

        const yConteudo = y + PADDING_Y;

        // Campo vazio no documento fica vazio aqui também.
        doc.fontSize(7.5).font('Helvetica');
        doc.text(linha.codigo || '', MARGEM + PADDING_X, yConteudo, {
          width: LARGURA_CODIGO - PADDING_X * 2,
        });
        doc.font('Helvetica-Bold').text(linha.nome || '', MARGEM + LARGURA_CODIGO + PADDING_X, yConteudo, {
          width: LARGURA_PRODUTO - PADDING_X * 2,
        });
        doc.font('Helvetica').text(
          linha.variacao || '',
          MARGEM + LARGURA_CODIGO + LARGURA_PRODUTO + PADDING_X,
          yConteudo,
          { width: LARGURA_VARIACAO - PADDING_X * 2 }
        );

        secao.colunas.forEach((rotulo, indice) => {
          const registro = linha.celulas[rotulo];
          const x = INICIO_PRECOS + indice * larguraPreco;
          if (registro && registro.preco !== null && registro.preco !== undefined) {
            doc.text(formatarPreco(registro.preco), x, yConteudo, {
              width: larguraPreco - PADDING_X,
              align: 'right',
            });
          } else if (registro) {
            doc
              .font('Helvetica-Oblique')
              .fillColor(COR_AVISO)
              .text(rotuloCelulaSemPreco(registro), x, yConteudo, {
                width: larguraPreco - PADDING_X,
                align: 'right',
              })
              .fillColor('#000000')
              .font('Helvetica');
          }
          // Célula sem registro aprovado fica em branco, como no documento.
        });

        // Observações da linha (correções, avisos, promoções, vigências),
        // dentro da mesma faixa da linha.
        if (observacoes) {
          doc
            .fontSize(7)
            .font('Helvetica-Oblique')
            .fillColor(COR_AVISO)
            .text(observacoes, MARGEM + LARGURA_CODIGO + PADDING_X, yConteudo + alturaConteudo + 3, {
              width: LARGURA_UTIL - LARGURA_CODIGO - PADDING_X * 2,
            })
            .fillColor('#000000')
            .fontSize(7.5)
            .font('Helvetica');
        }

        y += alturaLinha;

        // Separador horizontal entre as linhas, como as gridlines do xlsx.
        doc
          .moveTo(MARGEM, y)
          .lineTo(MARGEM + LARGURA_UTIL, y)
          .lineWidth(0.5)
          .strokeColor(COR_BORDA)
          .stroke();
      }

      y += 18; // respiro entre seções
    }

    doc
      .fontSize(7)
      .fillColor('#999999')
      .text(
        'Gerado pelo Extrator de Tabelas de Preços — registros aprovados em conferência humana.',
        MARGEM,
        Math.min(y + 6, FIM_PAGINA)
      );

    doc.end();
  });
}

module.exports = { gerarPdfExportacao };
