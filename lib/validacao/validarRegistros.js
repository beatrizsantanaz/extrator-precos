/**
 * Regras de validação e preparação dos registros para conferência humana.
 *
 * DECISÃO ARQUITETURAL — conferência humana obrigatória: preços alimentam
 * decisões comerciais. Permitir que a IA atualize preços sem supervisão
 * criaria risco direto de prejuízo financeiro (venda abaixo do custo por um
 * zero a menos, orçamento perdido por um zero a mais) e de responsabilização
 * contratual. Por isso NENHUM registro nasce aprovado: todos entram como
 * "pendente" ou "inconsistente", e a aprovação é sempre uma ação humana.
 *
 * CRITÉRIOS DE INCONSISTÊNCIA (o que manda o registro para revisão com
 * destaque, em vez de pendente comum):
 *  - Preço ausente sem justificativa do documento (sob consulta etc.).
 *  - Preço <= 0: tabelas de preço não têm valores negativos ou zerados.
 *  - Preço fora do padrão das demais variações do MESMO produto (razão
 *    acima de 10x em relação à mediana, com pelo menos 3 variações): captura
 *    erros clássicos de digitação/OCR de ordem de grandeza sem gerar falsos
 *    positivos em produtos genuinamente caros.
 *  - Flag "preco_suspeito" atribuída pela IA durante a interpretação.
 *  - Duplicidade: mesmo código+variação com preços divergentes.
 *  - Correção do fornecedor sem registro original correspondente.
 *
 * RASTREABILIDADE: cada registro preserva página de origem, método de
 * extração (texto+ia / ocr+ia), o preço como escrito no documento
 * (precoTexto) e, em correções, o preço original (precoOriginal). Sem isso a
 * conferência não tem como auditar o dado contra o PDF — e, em produção, não
 * haveria trilha para investigar um preço errado que chegou ao cadastro.
 */

const crypto = require('crypto');

// Razão entre preço e mediana das variações do mesmo produto acima da qual o
// valor é considerado fora do padrão. 10x evita falso positivo entre
// variações legítimas (ex.: tecido premium 3x mais caro).
const RAZAO_PRECO_FORA_DO_PADRAO = 10;

// Mínimo de variações com preço no grupo para a comparação ser significativa.
const MINIMO_VARIACOES_PARA_COMPARACAO = 3;

function mediana(valores) {
  const ordenados = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(ordenados.length / 2);
  return ordenados.length % 2 === 0
    ? (ordenados[meio - 1] + ordenados[meio]) / 2
    : ordenados[meio];
}

function chaveProduto(registro) {
  return (registro.nome || registro.codigo || '').toLowerCase().trim();
}

function chaveItem(registro) {
  // A coluna de preço integra a identidade do item: numa tabela em matriz,
  // "JAT-02 / 3 lugares" aparece uma vez por grade com preços diferentes —
  // isso é estrutura da tabela, não duplicidade.
  return [
    (registro.codigo || registro.nome || '').toLowerCase().trim(),
    (registro.variacao || '').toLowerCase().trim(),
    (registro.colunaPreco || '').toLowerCase().trim(),
  ].join('::');
}

/** Normaliza texto para comparação: minúsculas, sem acentos, sem espaços sobrando. */
function normalizar(texto) {
  return (texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Localiza os registros a que uma correção ou aviso se refere.
 *
 * As seções de correção identificam o produto por código + material/variação
 * (ex.: "CAM-01, couro"), mas raramente com o texto EXATO da linha original
 * ("Couro Legítimo Marrom"). Por isso o casamento é tolerante: código
 * comparado sem caixa/acentos, e variação por CONTINÊNCIA nos dois sentidos
 * ("couro" casa com "Couro Legítimo").
 *
 * Se a referência CITA uma variação e ela não casa com nenhum registro do
 * código, NÃO devolvemos nada: anexar a todos espalharia a informação em
 * linhas erradas (ex.: aviso do "Freijó" parar na linha "Preto fosco") — o
 * item vira pendência de revisão, nunca um palpite do sistema. O "todos do
 * código" só vale quando a referência não cita variação nenhuma.
 */
function encontrarCorrespondentes(registros, referencia) {
  const porIdentificacao = referencia.codigo
    ? registros.filter((r) => normalizar(r.codigo) === normalizar(referencia.codigo))
    : registros.filter(
        (r) => referencia.nome && normalizar(r.nome) === normalizar(referencia.nome)
      );

  // A referência pode citar a variação da linha ("couro legítimo") OU a
  // coluna de preço da matriz ("couro" = coluna Couro): comparamos o texto
  // citado contra os dois campos combinados do registro.
  const textoRef = normalizar(
    [referencia.variacao, referencia.colunaPreco].filter(Boolean).join(' ')
  );
  if (!textoRef || porIdentificacao.length === 0) return porIdentificacao;

  const porVariacao = porIdentificacao.filter((r) => {
    const textoRegistro = normalizar([r.variacao, r.colunaPreco].filter(Boolean).join(' '));
    return (
      textoRegistro !== '' &&
      (textoRegistro.includes(textoRef) || textoRef.includes(textoRegistro))
    );
  });
  return porVariacao;
}

/**
 * Aplica as correções e os avisos do fornecedor aos registros originais.
 *
 * CORREÇÃO (errata de preço): o registro original recebe o preço corrigido,
 * preservando o anterior em `precoOriginal` para auditoria, com observação
 * destacada; a linha de correção é absorvida. Só se aplica quando o alvo é
 * ÚNICO — correção ambígua (vários candidatos) ou sem correspondente vira
 * registro inconsistente, e a decisão fica com o revisor.
 *
 * AVISO (sai de linha em data futura, preço que volta a valer, condições de
 * pedido): não mexe em preço nenhum — o texto é anexado como observação a
 * TODOS os registros correspondentes, preservando a informação no exportado.
 */
function aplicarCorrecoesEAvisos(registros) {
  const correcoes = registros.filter((registro) => registro.tipo === 'correcao');
  const avisos = registros.filter((registro) => registro.tipo === 'aviso');
  const demais = registros.filter(
    (registro) => registro.tipo !== 'correcao' && registro.tipo !== 'aviso'
  );
  const naoAbsorvidos = [];

  for (const correcao of correcoes) {
    const alvos = encontrarCorrespondentes(demais, correcao);
    // Neste ponto o texto da IA já virou o array `observacoes` (montado na
    // normalização dos registros) — é de lá que o texto original sai.
    const textoCorrecao = correcao.observacoes.join(' ');

    if (alvos.length === 1 && correcao.preco !== null) {
      const alvo = alvos[0];
      alvo.precoOriginal = alvo.preco;
      alvo.preco = correcao.preco;
      alvo.observacoes.push(
        `Preço corrigido pelo fornecedor na página ${correcao.pagina}` +
          (textoCorrecao ? ` ("${textoCorrecao}")` : '') +
          `. Valor original: ${alvo.precoOriginal === null ? 'não informado' : alvo.precoOriginal}.`
      );
    } else {
      correcao.observacoes.push(
        alvos.length > 1
          ? `Correção do fornecedor com ${alvos.length} registros candidatos — aplique manualmente ao item correto.`
          : 'Correção informada pelo fornecedor sem registro correspondente identificado. Verifique manualmente no documento.'
      );
      correcao.inconsistencias.push('correcao_sem_correspondente');
      naoAbsorvidos.push(correcao);
    }
  }

  for (const aviso of avisos) {
    const alvos = encontrarCorrespondentes(demais, aviso);
    const texto =
      aviso.observacoes.join(' ') ||
      [aviso.nome, aviso.variacao, aviso.validade].filter(Boolean).join(' — ') ||
      'Aviso do fornecedor sem texto.';

    if (alvos.length > 0) {
      for (const alvo of alvos) {
        alvo.observacoes.push(`Aviso do fornecedor (página ${aviso.pagina}): ${texto}`);
      }
    } else {
      aviso.observacoes.push(
        'Aviso do fornecedor sem registro correspondente identificado. Verifique manualmente no documento.'
      );
      aviso.inconsistencias.push('aviso_sem_correspondente');
      naoAbsorvidos.push(aviso);
    }
  }

  return [...demais, ...naoAbsorvidos];
}

/**
 * Valida os registros estruturados pela IA e os prepara para a interface de
 * conferência: id, status inicial, observações e marcadores de inconsistência.
 *
 * @param {Array} registrosBrutos registros validados estruturalmente
 *   (saída de `estruturarComIa`).
 * @returns {Array} registros prontos para conferência.
 */
function validarRegistros(registrosBrutos) {
  // Normaliza a base de cada registro antes das regras de negócio.
  let registros = registrosBrutos.map((bruto) => ({
    id: crypto.randomUUID(),
    codigo: bruto.codigo,
    nome: bruto.nome,
    variacao: bruto.variacao,
    colunaPreco: bruto.colunaPreco ?? null,
    preco: bruto.preco,
    precoTexto: bruto.precoTexto,
    precoOriginal: null,
    pagina: bruto.pagina,
    tipo: bruto.tipo,
    validade: bruto.validade,
    flags: bruto.flags || [],
    metodoExtracao: bruto.metodoExtracao || 'texto+ia',
    observacoes: bruto.observacao ? [bruto.observacao] : [],
    inconsistencias: [],
    status: 'pendente',
  }));

  registros = aplicarCorrecoesEAvisos(registros);

  // --- Regras por registro ---------------------------------------------
  for (const registro of registros) {
    // Nome ausente NÃO é inconsistência: o documento omite o nome nas linhas
    // de variação, e o pipeline espelha o documento em vez de deduzir nomes
    // (dedução automática herdava o produto errado em tabelas com blocos).
    // O vínculo é feito pelo revisor, com o PDF ao lado.

    const semPrecoJustificado =
      registro.flags.includes('sob_consulta') ||
      registro.flags.includes('indisponivel') ||
      registro.flags.includes('descontinuado');

    if (registro.preco === null && !semPrecoJustificado) {
      registro.inconsistencias.push('preco_ausente');
      registro.observacoes.push('Preço ausente ou ilegível no documento.');
    }

    if (registro.preco !== null && registro.preco <= 0) {
      registro.inconsistencias.push('preco_invalido');
      registro.observacoes.push('Preço menor ou igual a zero.');
    }

    if (registro.flags.includes('preco_suspeito')) {
      registro.inconsistencias.push('preco_suspeito');
      registro.observacoes.push(
        'Preço sinalizado como suspeito na interpretação. O valor NÃO foi alterado automaticamente.'
      );
    }

    if (registro.flags.includes('sob_consulta')) {
      registro.observacoes.push('Preço sob consulta — não convertido em valor numérico.');
    }
    if (registro.flags.includes('indisponivel')) {
      registro.observacoes.push('Variação indisponível segundo o fornecedor.');
    }
    if (registro.flags.includes('descontinuado')) {
      registro.observacoes.push('Produto descontinuado segundo o fornecedor.');
    }
    if (registro.tipo === 'promocao') {
      registro.observacoes.push(
        `Preço promocional${registro.validade ? ` com validade: ${registro.validade}` : ' (validade não informada)'}.`
      );
    }
  }

  // --- Preço fora do padrão do grupo (mesmo produto) --------------------
  const grupos = new Map();
  for (const registro of registros) {
    const chave = chaveProduto(registro);
    if (!chave) continue;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(registro);
  }
  for (const grupo of grupos.values()) {
    const precos = grupo.filter((r) => r.preco !== null && r.preco > 0).map((r) => r.preco);
    if (precos.length < MINIMO_VARIACOES_PARA_COMPARACAO) continue;
    const med = mediana(precos);
    if (med <= 0) continue;
    for (const registro of grupo) {
      if (registro.preco === null || registro.preco <= 0) continue;
      const razao = registro.preco / med;
      if (razao >= RAZAO_PRECO_FORA_DO_PADRAO || razao <= 1 / RAZAO_PRECO_FORA_DO_PADRAO) {
        if (!registro.inconsistencias.includes('preco_fora_do_padrao')) {
          registro.inconsistencias.push('preco_fora_do_padrao');
          registro.observacoes.push(
            `Preço destoa das demais variações do produto (mediana R$ ${med.toFixed(2)}). Verifique no documento.`
          );
        }
      }
    }
  }

  // --- Duplicidade com preços divergentes --------------------------------
  const porItem = new Map();
  for (const registro of registros) {
    const chave = chaveItem(registro);
    if (chave === '::') continue;
    if (!porItem.has(chave)) porItem.set(chave, []);
    porItem.get(chave).push(registro);
  }
  for (const duplicados of porItem.values()) {
    if (duplicados.length < 2) continue;
    const precosDistintos = new Set(
      duplicados.filter((r) => r.preco !== null).map((r) => r.preco)
    );
    if (precosDistintos.size > 1) {
      for (const registro of duplicados) {
        if (!registro.inconsistencias.includes('duplicado_preco_divergente')) {
          registro.inconsistencias.push('duplicado_preco_divergente');
          registro.observacoes.push(
            'Item aparece mais de uma vez no documento com preços diferentes.'
          );
        }
      }
    }
  }

  // Status final: qualquer inconsistência destaca o registro para revisão.
  for (const registro of registros) {
    registro.status = registro.inconsistencias.length > 0 ? 'inconsistente' : 'pendente';
  }

  return registros;
}

module.exports = { validarRegistros };
