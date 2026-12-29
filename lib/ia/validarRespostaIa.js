/**
 * Validação estrutural da resposta da IA.
 *
 * DECISÃO ARQUITETURAL: modelos de linguagem podem devolver JSON malformado,
 * campos com tipos errados ou estruturas inesperadas, mesmo quando instruídos
 * a responder JSON puro. Nunca confiamos cegamente na resposta: ela passa
 * por este validador antes de entrar no pipeline. Se a estrutura for
 * irrecuperável, o lote falha com erro explícito (sem simular resultados).
 *
 * A validação é tolerante no que é seguro ser (coerção de tipos simples,
 * descarte de flags desconhecidas) e rígida no que importa (preco precisa ser
 * número ou null — nunca string "1.234,56" silenciosamente ignorada).
 */

const FLAGS_VALIDAS = new Set([
  'sob_consulta',
  'indisponivel',
  'descontinuado',
  'preco_suspeito',
  'dado_incompleto',
]);

const TIPOS_VALIDOS = new Set(['normal', 'promocao', 'correcao', 'aviso']);

/**
 * Tenta extrair o objeto JSON do texto retornado pelo modelo. Mesmo com
 * `responseMimeType: application/json`, alguns modelos envolvem a resposta em
 * cercas de markdown (```json ... ```) — removemos antes de interpretar.
 */
function interpretarJson(textoResposta) {
  let texto = textoResposta.trim();
  const cercado = texto.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (cercado) texto = cercado[1];

  try {
    return JSON.parse(texto);
  } catch {
    // Último recurso: localizar o primeiro "{" e o último "}" — cobre casos
    // em que o modelo adiciona frases antes/depois do JSON.
    const inicio = texto.indexOf('{');
    const fim = texto.lastIndexOf('}');
    if (inicio >= 0 && fim > inicio) {
      try {
        return JSON.parse(texto.slice(inicio, fim + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function textoOuNull(valor) {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim();
  return texto === '' || texto.toLowerCase() === 'null' ? null : texto;
}

/**
 * Converte o preço para número ou null. Aceita number diretamente; strings
 * numéricas em formato brasileiro ("1.234,56") ou internacional ("1234.56")
 * são convertidas — modelos locais às vezes devolvem string mesmo instruídos
 * do contrário. Qualquer outra coisa vira null com flag de dado incompleto.
 */
function normalizarPreco(valor) {
  if (valor === null || valor === undefined) return { preco: null, falhou: false };
  if (typeof valor === 'number' && Number.isFinite(valor)) {
    return { preco: valor, falhou: false };
  }
  if (typeof valor === 'string') {
    const limpo = valor.replace(/[R$\s]/gi, '');
    if (limpo === '') return { preco: null, falhou: false };
    // Formato brasileiro: 1.234,56 → 1234.56
    const brasileiro = limpo.replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    const numero = parseFloat(brasileiro);
    if (Number.isFinite(numero)) return { preco: numero, falhou: false };
  }
  return { preco: null, falhou: true };
}

/**
 * Valida e normaliza a resposta de um lote.
 *
 * @param {string} textoResposta texto bruto devolvido pelo modelo.
 * @param {number[]} paginasEsperadas números das páginas do lote (para
 *   corrigir/limitar o campo `pagina` de cada registro).
 * @returns {{registros: Array, contexto: object}} estrutura validada.
 * @throws {Error} se o JSON for irrecuperável.
 */
function validarRespostaIa(textoResposta, paginasEsperadas) {
  const dados = interpretarJson(textoResposta);
  if (!dados || typeof dados !== 'object') {
    throw new Error(
      'A IA retornou uma resposta que não é JSON válido. O lote não foi processado (nenhum resultado foi simulado).'
    );
  }
  if (!Array.isArray(dados.registros)) {
    throw new Error('A resposta da IA não contém a lista "registros" esperada.');
  }

  const registros = dados.registros
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const { preco, falhou } = normalizarPreco(item.preco);
      const flags = Array.isArray(item.flags)
        ? item.flags.filter((flag) => FLAGS_VALIDAS.has(flag))
        : [];
      if (falhou && !flags.includes('dado_incompleto')) flags.push('dado_incompleto');

      // Página fora do lote indica alucinação de contexto: fixamos na
      // primeira página do lote e sinalizamos para conferência.
      let pagina = Number(item.pagina);
      if (!paginasEsperadas.includes(pagina)) {
        pagina = paginasEsperadas[0];
        if (!flags.includes('dado_incompleto')) flags.push('dado_incompleto');
      }

      return {
        codigo: textoOuNull(item.codigo),
        nome: textoOuNull(item.nome),
        variacao: textoOuNull(item.variacao),
        colunaPreco: textoOuNull(item.colunaPreco),
        preco,
        precoTexto: textoOuNull(item.precoTexto),
        pagina,
        tipo: TIPOS_VALIDOS.has(item.tipo) ? item.tipo : 'normal',
        validade: textoOuNull(item.validade),
        flags,
        observacao: textoOuNull(item.observacao),
      };
    })
    // Linhas sem nome são legítimas (o documento omite o nome em linhas de
    // variação e o pipeline não deduz nomes). Ruído de verdade é o registro
    // sem NENHUMA informação útil: nem identificação, nem variação, nem preço.
    .filter(
      (registro) =>
        registro.nome || registro.codigo || registro.variacao || registro.preco !== null
    );

  const contextoBruto = dados.contexto && typeof dados.contexto === 'object' ? dados.contexto : {};
  // O contexto entre lotes carrega apenas estrutura (colunas) e avisos.
  // Nome/código do "último produto" ficam de fora DE PROPÓSITO: serviam à
  // propagação de nomes, que foi abolida — e mantê-los no contexto induzia o
  // modelo a preencher nomes que não estão na linha.
  const contexto = {
    colunasTabela: textoOuNull(contextoBruto.colunasTabela),
    avisosFornecedor: textoOuNull(contextoBruto.avisosFornecedor),
  };

  return { registros, contexto };
}

module.exports = { validarRespostaIa, normalizarPreco, interpretarJson };
