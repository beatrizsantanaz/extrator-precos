/**
 * OCR de páginas digitalizadas.
 *
 * DECISÃO ARQUITETURAL: usamos o Tesseract (via tesseract.js, gratuito e
 * open source) em vez de IA multimodal como caminho padrão para páginas
 * escaneadas por três motivos:
 *  1. Custo: enviar imagens para a API consome muito mais tokens da camada
 *     gratuita do que enviar texto. O OCR local é ilimitado.
 *  2. Separação de responsabilidades: o OCR converte imagem em texto; a IA
 *     fica responsável apenas pela interpretação semântica — o mesmo papel
 *     que ela tem nas páginas textuais. O pipeline fica uniforme.
 *  3. Disponibilidade: o OCR roda localmente e não depende de o modelo
 *     gratuito do momento aceitar imagens.
 *
 * LIMITAÇÃO: a qualidade do OCR depende da resolução e nitidez do scan.
 * Documentos muito degradados podem gerar texto ruidoso; por isso cada
 * registro carrega o método de extração ("ocr"), permitindo que a conferência
 * humana dê atenção extra a esses casos. Uma evolução natural seria enviar a
 * imagem à IA multimodal quando a confiança média do Tesseract ficar abaixo
 * de um limiar.
 */

const path = require('path');

// Confiança média (0-100) abaixo da qual sinalizamos o resultado do OCR como
// de baixa qualidade. O valor não bloqueia o processamento: apenas gera uma
// observação que acompanha os registros até a conferência humana.
const CONFIANCA_MINIMA_OCR = 60;

// Escala de renderização da página para imagem. 2x (~150dpi) equilibra
// qualidade de OCR e consumo de memória.
const ESCALA_RENDERIZACAO = 2;

/**
 * Renderiza uma página do PDF em imagem PNG usando @napi-rs/canvas
 * (binários pré-compilados, sem dependências de sistema).
 *
 * @param {object} documento documento pdfjs já aberto.
 * @param {number} numeroPagina página 1-indexada.
 * @returns {Promise<Buffer>} PNG da página renderizada.
 */
async function renderizarPaginaComoImagem(documento, numeroPagina) {
  const { createCanvas } = require('@napi-rs/canvas');
  const pagina = await documento.getPage(numeroPagina);
  const viewport = pagina.getViewport({ scale: ESCALA_RENDERIZACAO });

  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const contexto = canvas.getContext('2d');

  // Fundo branco: páginas escaneadas podem ter transparência, e o Tesseract
  // trabalha melhor com fundo sólido.
  contexto.fillStyle = '#ffffff';
  contexto.fillRect(0, 0, canvas.width, canvas.height);

  await pagina.render({ canvasContext: contexto, viewport }).promise;
  pagina.cleanup();

  return canvas.toBuffer('image/png');
}

/**
 * Executa OCR em uma imagem PNG e devolve as linhas de texto reconhecidas.
 *
 * O worker do Tesseract é criado e destruído por documento (não por página)
 * pelo chamador, pois a inicialização carrega o modelo de idioma (~15 MB,
 * baixado uma única vez e mantido em cache local em `.cache-tesseract/`).
 *
 * @param {object} worker worker do tesseract.js já inicializado.
 * @param {Buffer} imagemPng imagem da página.
 * @returns {Promise<{linhas: string[], confianca: number, baixaQualidade: boolean}>}
 */
async function reconhecerTexto(worker, imagemPng) {
  const { data } = await worker.recognize(imagemPng);

  const linhas = (data.text || '')
    .split('\n')
    .map((linha) => linha.trim())
    .filter((linha) => linha !== '');

  const confianca = Math.round(data.confidence || 0);

  return {
    linhas,
    confianca,
    baixaQualidade: confianca < CONFIANCA_MINIMA_OCR,
  };
}

/**
 * Cria o worker do Tesseract configurado para português.
 *
 * Os arquivos de idioma são baixados do CDN oficial na primeira execução e
 * ficam em cache no diretório do projeto, evitando novo download.
 */
async function criarWorkerOcr() {
  const { createWorker } = require('tesseract.js');
  return createWorker('por', 1, {
    cachePath: path.join(process.cwd(), '.cache-tesseract'),
  });
}

module.exports = {
  renderizarPaginaComoImagem,
  reconhecerTexto,
  criarWorkerOcr,
  CONFIANCA_MINIMA_OCR,
};
