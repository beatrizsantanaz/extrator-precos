/**
 * POST /api/processar 
 *
 * Chega um PDF, sai uma lista de registros prontos para conferência. No meio
 * do caminho: validação do upload, classificação das páginas (texto nativo ou
 * scan?), extração com pdfjs, OCR com Tesseract onde for imagem, IA para dar
 * sentido ao texto extraído e, por fim, as regras de validação que decidem o
 * que merece destaque na revisão humana.
 *
 * Por que streaming? OCR + IA levam dezenas de segundos, e ninguém confia em
 * tela congelada com spinner. Então a rota vai narrando o que faz: cada linha
 * da resposta é um JSON (NDJSON) que o navegador lê na hora — "executando OCR
 * na página 4", "interpretando com IA"... WebSocket ou fila fariam o mesmo
 * com muito mais peça móvel; para validar o MVP, isso aqui resolve.
 *
 * E a segurança do arquivo? O PDF cai num diretório temporário com nome
 * aleatório, prova que é PDF pelos primeiros bytes, respeita o limite de tamanho do .env
 * e é apagado no finally, dando certo ou errado. O servidor não guarda nada.
 * Com documentos comerciais reais em produção, a conversa muda: criptografia,
 * controle de acesso e política de retenção se tornam necessários.
 */

const fs = require('fs/promises');
const { analisarPdf } = require('../../lib/extracao/analisarPdf');
const {
  renderizarPaginaComoImagem,
  reconhecerTexto,
  criarWorkerOcr,
  CONFIANCA_MINIMA_OCR,
} = require('../../lib/extracao/ocr');
const { estruturarComIa } = require('../../lib/ia/estruturar');
const { validarRegistros } = require('../../lib/validacao/validarRegistros');

// O Next tentaria interpretar o corpo como JSON e quebraria o multipart —
// desligamos o parser dele e deixamos o formidable cuidar do upload.
export const config = {
  api: {
    bodyParser: false,
    // Sem teto de resposta: documentos grandes geram muitos registros.
    responseLimit: false,
  },
};

function tamanhoMaximoBytes() {
  const mb = parseInt(process.env.UPLOAD_MAX_MB || '20', 10) || 20;
  return mb * 1024 * 1024;
}

/**
 * Recebe o upload e só deixa passar o que for PDF de verdade.
 * Devolve o conteúdo em memória e o caminho temporário (para apagar depois).
 */
async function receberUpload(req) {
  const { default: formidable } = await import('formidable');
  const form = formidable({
    maxFileSize: tamanhoMaximoBytes(),
    maxFiles: 1,
  });

  const [, files] = await form.parse(req);
  const arquivo = files.arquivo?.[0];
  if (!arquivo) {
    throw new Error('Nenhum arquivo recebido. Envie um PDF no campo "arquivo".');
  }

  // Extensão e mimetype vêm do cliente — qualquer um renomeia um .exe para
  // .pdf. Os primeiros bytes do arquivo não mentem: tem que começar com %PDF-.
  const conteudo = await fs.readFile(arquivo.filepath);
  if (conteudo.subarray(0, 5).toString('latin1') !== '%PDF-') {
    await fs.unlink(arquivo.filepath).catch(() => {});
    throw new Error('O arquivo enviado não é um PDF válido.');
  }

  return {
    caminhoTemporario: arquivo.filepath,
    nomeOriginal: arquivo.originalFilename || 'documento.pdf',
    conteudo,
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ erro: 'Método não permitido. Use POST.' });
    return;
  }

  // Daqui em diante a resposta é um "diário de bordo": um JSON por linha,
  // escrito conforme o pipeline avança, que o frontend lê em tempo real.
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  const emitir = (evento) => {
    res.write(`${JSON.stringify(evento)}\n`);
  };
  const etapa = (mensagem) => emitir({ tipo: 'etapa', mensagem });

  let caminhoTemporario = null;
  let documento = null;
  let workerOcr = null;

  try {
    etapa('Recebendo e validando o arquivo');
    const upload = await receberUpload(req);
    caminhoTemporario = upload.caminhoTemporario;

    etapa('Analisando as páginas do PDF');
    const analise = await analisarPdf(upload.conteudo);
    documento = analise.documento;
    const paginas = analise.paginas;

    const digitalizadas = paginas.filter((pagina) => pagina.tipo === 'digitalizada');
    const textuais = paginas.filter((pagina) => pagina.tipo === 'textual');
    emitir({
      tipo: 'analise',
      totalPaginas: paginas.length,
      paginasTextuais: textuais.map((pagina) => pagina.numero),
      paginasDigitalizadas: digitalizadas.map((pagina) => pagina.numero),
    });

    // OCR só onde precisa: página com camada de texto já foi extraída de
    // graça pelo pdfjs; gastar Tesseract nela seria retrabalho com ruído.
    if (digitalizadas.length > 0) {
      etapa('Preparando OCR (primeira execução baixa o modelo de idioma)');
      workerOcr = await criarWorkerOcr();

      for (const pagina of digitalizadas) {
        etapa(`Executando OCR na página ${pagina.numero}`);
        const imagem = await renderizarPaginaComoImagem(documento, pagina.numero);
        const resultado = await reconhecerTexto(workerOcr, imagem);
        pagina.linhas = resultado.linhas;
        if (resultado.baixaQualidade) {
          pagina.avisoOcr = `confiança ${resultado.confianca}% — abaixo do mínimo de ${CONFIANCA_MINIMA_OCR}%`;
        }
      }

      await workerOcr.terminate();
      workerOcr = null;
    }

    // Extração e renderização concluídas: o pdfjs já deu o que tinha que
    // dar, liberamos a memória antes das etapas pesadas de IA.
    await documento.destroy();
    documento = null;

    // Agora sim a IA: recebe o texto já organizado (linhas e colunas) e
    // devolve registros estruturados, em lotes de páginas com contexto
    // encadeado — detalhes em lib/ia/estruturar.js.
    const registrosBrutos = await estruturarComIa(paginas, etapa);

    etapa('Aplicando regras de validação');
    const registros = validarRegistros(registrosBrutos);

    emitir({
      tipo: 'concluido',
      registros,
      resumo: {
        nomeArquivo: upload.nomeOriginal,
        totalPaginas: paginas.length,
        paginasDigitalizadas: digitalizadas.map((pagina) => pagina.numero),
        totalRegistros: registros.length,
        inconsistentes: registros.filter((r) => r.status === 'inconsistente').length,
      },
    });
  } catch (erro) {
    // Deu errado? O usuário fica sabendo exatamente o quê. Nada de engolir a
    // falha e devolver resultado inventado — regra de ouro deste MVP.
    emitir({ tipo: 'erro', mensagem: erro.message || 'Falha inesperada no processamento.' });
  } finally {
    // Aconteça o que acontecer, nada fica para trás: worker de OCR morto,
    // memória do pdfjs liberada e o PDF temporário apagado do disco.
    if (workerOcr) await workerOcr.terminate().catch(() => {});
    if (documento) await documento.destroy().catch(() => {});
    if (caminhoTemporario) await fs.unlink(caminhoTemporario).catch(() => {});
    res.end();
  }
}
