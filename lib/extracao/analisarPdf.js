/**
 * Extração convencional de texto de PDFs com preservação de layout.
 *
 * DECISÃO ARQUITETURAL: usamos o pdfjs-dist (biblioteca open source da
 * Mozilla) em vez de delegar o PDF inteiro à IA porque:
 *  1. Páginas com camada de texto não precisam de OCR nem de IA multimodal —
 *     a extração direta é determinística, gratuita e sem erros de leitura.
 *  2. O pdfjs fornece a POSIÇÃO (x, y) de cada fragmento de texto, o que nos
 *     permite reconstruir linhas e colunas das tabelas. Essa estrutura
 *     espacial é enviada à IA como texto tabulado, reduzindo drasticamente a
 *     chance de o modelo associar um preço ao produto errado.
 *  3. Reduz o consumo da camada gratuita de IA: o modelo recebe texto já
 *     organizado, não imagens pesadas de todas as páginas.
 *
 * LIMITAÇÃO: a reconstrução de colunas usa heurística de espaçamento
 * horizontal. Tabelas com células mescladas de forma incomum podem exigir
 * ajuste do limiar `LARGURA_MINIMA_COLUNA`.
 */

const path = require('path');

// Limiar de caracteres "reais" para considerar que a página tem camada de
// texto utilizável. Páginas digitalizadas (imagem) normalmente retornam 0
// caracteres; algumas retornam resíduos (número de página, rodapé), por isso
// o limiar não é zero.
const MINIMO_CARACTERES_PAGINA_TEXTUAL = 40;

// Diferença vertical máxima (em unidades do PDF) para dois fragmentos serem
// considerados parte da mesma linha visual.
const TOLERANCIA_VERTICAL_LINHA = 3;

// Espaço horizontal mínimo entre fragmentos para inserirmos um separador de
// coluna ("|") no modo simples (páginas sem estrutura tabular detectada).
const LARGURA_MINIMA_COLUNA = 12;

// Tolerância horizontal para considerar que dois fragmentos começam na mesma
// coluna da tabela (as posições variam 1-2 unidades entre linhas).
const TOLERANCIA_COLUNA = 8;

// Uma posição X só vira "coluna da tabela" se aparecer em pelo menos este
// número de linhas distintas. Evita que parágrafos corridos e títulos criem
// colunas falsas.
const MINIMO_LINHAS_PARA_COLUNA = 3;

/**
 * Carrega o build "legacy" do pdfjs, que funciona em Node.js sem DOM.
 * O import dinâmico é necessário porque o pacote é ESM.
 */
async function carregarPdfjs() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs;
}

/**
 * Abre o PDF e devolve o documento pdfjs. O chamador é responsável por
 * chamar `documento.destroy()` ao final para liberar memória.
 */
async function abrirDocumento(bufferPdf) {
  const pdfjs = await carregarPdfjs();
  const tarefa = pdfjs.getDocument({
    data: new Uint8Array(bufferPdf),
    // Fontes padrão embutidas no pacote: necessárias para renderizar páginas
    // digitalizadas em imagem (etapa de OCR) sem avisos de fonte ausente.
    standardFontDataUrl: path.join(
      path.dirname(require.resolve('pdfjs-dist/package.json')),
      'standard_fonts/'
    ),
    // Desabilita web workers: em Node processamos na própria thread.
    useWorkerFetch: false,
    isEvalSupported: false,
  });
  return tarefa.promise;
}

/**
 * Reconstrói as linhas visuais de uma página a partir dos fragmentos de
 * texto posicionados que o pdfjs retorna.
 *
 * O ponto crítico são tabelas com CÉLULAS VAZIAS — nome do produto só na
 * primeira linha do bloco, matriz de preços (Grade 1 | Grade 2 | Grade 3)
 * com lacunas. Se as células vazias simplesmente sumirem, todos os valores
 * deslizam para a esquerda e a IA associa preço à coluna errada.
 *
 * Por isso a reconstrução trabalha em dois modos:
 *  1. TABULAR: detecta as colunas da página pelas posições X que se repetem
 *     em várias linhas, e monta cada linha como uma grade de células — as
 *     vazias viram espaços entre os "|", preservando o alinhamento vertical
 *     da tabela original.
 *  2. SIMPLES (fallback): páginas sem estrutura tabular (cartas, avisos) são
 *     montadas por espaçamento, como texto corrido.
 */
function reconstruirLinhas(itensTexto) {
  const fragmentos = itensTexto
    .filter((item) => item.str && item.str.trim() !== '')
    .map((item) => ({
      texto: item.str,
      x: item.transform[4],
      y: item.transform[5],
      largura: item.width || 0,
    }));

  if (fragmentos.length === 0) return [];

  // Agrupa por Y com tolerância (PDFs raramente alinham Y com exatidão).
  const linhas = [];
  for (const frag of fragmentos) {
    const linhaExistente = linhas.find(
      (l) => Math.abs(l.y - frag.y) <= TOLERANCIA_VERTICAL_LINHA
    );
    if (linhaExistente) {
      linhaExistente.fragmentos.push(frag);
    } else {
      linhas.push({ y: frag.y, fragmentos: [frag] });
    }
  }

  // Y no PDF cresce de baixo para cima; ordenamos do topo para a base.
  linhas.sort((a, b) => b.y - a.y);
  for (const linha of linhas) linha.fragmentos.sort((a, b) => a.x - b.x);

  // --- Detecção de colunas: posições X iniciais que se repetem ------------
  // Cada cluster acumula os X próximos entre si e conta em quantas linhas
  // distintas aparece. Clusters recorrentes são as colunas da tabela.
  const clusters = [];
  linhas.forEach((linha, indiceLinha) => {
    for (const frag of linha.fragmentos) {
      const cluster = clusters.find((c) => Math.abs(c.x - frag.x) <= TOLERANCIA_COLUNA);
      if (cluster) {
        // Média móvel: estabiliza a posição do cluster.
        cluster.x = (cluster.x * cluster.ocorrencias + frag.x) / (cluster.ocorrencias + 1);
        cluster.ocorrencias += 1;
        cluster.linhas.add(indiceLinha);
      } else {
        clusters.push({ x: frag.x, ocorrencias: 1, linhas: new Set([indiceLinha]) });
      }
    }
  });
  const colunas = clusters
    .filter((c) => c.linhas.size >= MINIMO_LINHAS_PARA_COLUNA)
    .sort((a, b) => a.x - b.x);

  // --- Modo TABULAR: monta cada linha como grade de células ----------------
  if (colunas.length >= 2) {
    return linhas.map((linha) => {
      const celulas = new Array(colunas.length).fill('');
      for (const frag of linha.fragmentos) {
        // O fragmento pertence à última coluna que começa até a posição dele
        // (com tolerância); texto antes da primeira coluna cai na célula 0.
        let indice = 0;
        for (let c = colunas.length - 1; c >= 0; c--) {
          if (frag.x >= colunas[c].x - TOLERANCIA_COLUNA) {
            indice = c;
            break;
          }
        }
        celulas[indice] += (celulas[indice] ? ' ' : '') + frag.texto.trim();
      }
      // Células vazias do MEIO são preservadas (alinhamento das colunas);
      // as do final são descartadas para reduzir ruído no prompt.
      let ultima = celulas.length - 1;
      while (ultima > 0 && celulas[ultima] === '') ultima--;
      return celulas.slice(0, ultima + 1).join(' | ');
    });
  }

  // --- Modo SIMPLES: junção por espaçamento (texto corrido) ----------------
  return linhas.map((linha) => {
    let texto = '';
    let fimAnterior = null;
    for (const frag of linha.fragmentos) {
      if (fimAnterior !== null) {
        const intervalo = frag.x - fimAnterior;
        texto += intervalo >= LARGURA_MINIMA_COLUNA ? ' | ' : ' ';
      }
      texto += frag.texto.trim();
      fimAnterior = frag.x + frag.largura;
    }
    return texto;
  });
}

/**
 * Analisa todas as páginas do PDF e classifica cada uma como "textual"
 * (possui camada de texto extraível) ou "digitalizada" (imagem escaneada,
 * exigirá OCR). Para páginas textuais, já devolve as linhas reconstruídas.
 *
 * @param {Buffer} bufferPdf conteúdo binário do PDF enviado.
 * @returns {Promise<{documento: object, paginas: Array}>} o documento pdfjs
 *   (mantido aberto para a etapa de OCR renderizar as páginas digitalizadas)
 *   e a lista de páginas analisadas.
 */
async function analisarPdf(bufferPdf) {
  const documento = await abrirDocumento(bufferPdf);
  const paginas = [];

  for (let numero = 1; numero <= documento.numPages; numero++) {
    const pagina = await documento.getPage(numero);
    const conteudo = await pagina.getTextContent();
    const linhas = reconstruirLinhas(conteudo.items);
    const totalCaracteres = linhas.join('').replace(/\s/g, '').length;
    const textual = totalCaracteres >= MINIMO_CARACTERES_PAGINA_TEXTUAL;

    paginas.push({
      numero,
      tipo: textual ? 'textual' : 'digitalizada',
      // Linhas só são úteis para páginas textuais; digitalizadas passarão
      // pelo OCR que gera suas próprias linhas.
      linhas: textual ? linhas : [],
    });

    pagina.cleanup();
  }

  return { documento, paginas };
}

module.exports = { analisarPdf, reconstruirLinhas };
