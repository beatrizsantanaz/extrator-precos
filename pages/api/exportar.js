/**
 * Rota de exportação: recebe os registros APROVADOS na conferência e devolve
 * o arquivo no formato pedido — planilha XLSX (ExcelJS) ou relatório em PDF
 * (pdfkit).
 *
 * DECISÃO ARQUITETURAL: como o MVP não usa banco de dados, o estado da
 * conferência vive no navegador e é enviado ao servidor apenas no momento da
 * exportação. A rota ainda assim re-filtra por status "aprovado" — defesa em
 * profundidade: mesmo que o frontend envie registros a mais por bug, nada
 * não aprovado entra no arquivo.
 */

const { gerarXlsx } = require('../../lib/exportacao/gerarXlsx');
const { gerarPdfExportacao } = require('../../lib/exportacao/gerarPdfExportacao');

export const config = {
  api: {
    // Limite generoso para listas grandes de registros aprovados.
    bodyParser: { sizeLimit: '10mb' },
    responseLimit: false,
  },
};

const FORMATOS = {
  xlsx: {
    gerar: gerarXlsx,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    nomeArquivo: 'precos-aprovados.xlsx',
  },
  pdf: {
    gerar: gerarPdfExportacao,
    contentType: 'application/pdf',
    nomeArquivo: 'precos-aprovados.pdf',
  },
};

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ erro: 'Método não permitido. Use POST.' });
    return;
  }

  try {
    const { registros, nomeArquivo, formato } = req.body || {};
    if (!Array.isArray(registros)) {
      res.status(400).json({ erro: 'Corpo inválido: esperado { registros: [...] }.' });
      return;
    }

    const saida = FORMATOS[formato || 'xlsx'];
    if (!saida) {
      res.status(400).json({ erro: `Formato desconhecido: "${formato}". Use "xlsx" ou "pdf".` });
      return;
    }

    const aprovados = registros.filter((registro) => registro?.status === 'aprovado');
    if (aprovados.length === 0) {
      res.status(400).json({ erro: 'Nenhum registro aprovado para exportar.' });
      return;
    }

    const buffer = await saida.gerar(aprovados, { nomeArquivo });

    res.setHeader('Content-Type', saida.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${saida.nomeArquivo}"`);
    res.status(200).send(Buffer.from(buffer));
  } catch (erro) {
    res.status(500).json({ erro: `Falha ao gerar o arquivo: ${erro.message}` });
  }
}
