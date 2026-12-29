/**
 * Provedor de IA: Google Gemini (camada gratuita).
 *
 * DECISÃO ARQUITETURAL — modelo gratuito: o MVP existe para validar a
 * viabilidade técnica da extração ANTES de assumir custos recorrentes com
 * APIs pagas. Por isso:
 *  - A chave e o modelo vêm de variáveis de ambiente (.env), nunca
 *    hard-coded, e ficam apenas no servidor — o frontend não as vê.
 *  - NÃO há fallback automático para APIs pagas: se a chamada falhar, o
 *    erro é propagado ao usuário com uma mensagem clara. Resultados nunca
 *    são simulados.
 *
 * TRATAMENTO DE ERROS — limites da camada gratuita: o Gemini gratuito limita
 * requisições por minuto (HTTP 429). Aplicamos retry com espera exponencial
 * respeitando o `retryDelay` sugerido pela API, com número máximo de
 * tentativas. Erros 5xx também são re-tentados; erros de autenticação (401/
 * 403) e de requisição (400) falham imediatamente, pois retry não resolve.
 *
 * A função `chamarIa` é o único ponto de contato do pipeline com o modelo:
 * trocar de provedor no futuro (outro serviço, modelo local) significa
 * alterar apenas este módulo.
 */

// 3 tentativas por modelo, com espera exponencial (5s e 10s entre elas).
// Combinado com a lista de modelos alternativos em chamarIa, o pipeline
// atravessa picos de demanda (HTTP 503) sem estourar o erro para o usuário;
// se tudo falhar, o erro real chega à tela.
const TENTATIVAS_MAXIMAS = 3;
const ESPERA_BASE_MS = 5000;

function aguardar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extrai o tempo de espera sugerido pela API do Gemini em respostas 429,
 * quando presente (campo RetryInfo no corpo do erro).
 */
function extrairRetryDelayMs(corpoErro) {
  try {
    const detalhes = corpoErro?.error?.details || [];
    for (const detalhe of detalhes) {
      if (detalhe['@type']?.includes('RetryInfo') && detalhe.retryDelay) {
        const segundos = parseFloat(String(detalhe.retryDelay).replace('s', ''));
        if (!Number.isNaN(segundos)) return Math.ceil(segundos * 1000);
      }
    }
  } catch {
    // Corpo de erro fora do padrão: usa a espera exponencial padrão.
  }
  return null;
}

/**
 * Chama UM modelo do Gemini (API REST v1beta) pedindo resposta em JSON, com
 * retry para limite de requisições (429) e instabilidade (5xx).
 * Documentação: https://ai.google.dev/gemini-api/docs
 *
 * Erros que retry não resolve (chave inválida, requisição malformada) são
 * lançados com `definitivo = true`, sinalizando ao chamador que não adianta
 * tentar outro modelo da lista.
 */
async function chamarModelo(prompt, modelo, chave) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`;
  const corpo = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      // Temperatura 0: queremos extração determinística, não criatividade.
      temperature: 0,
      // Força o modelo a responder JSON puro, sem cercas de markdown.
      responseMimeType: 'application/json',
    },
  };

  let ultimoErro = null;
  for (let tentativa = 1; tentativa <= TENTATIVAS_MAXIMAS; tentativa++) {
    const resposta = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // A chave vai em header (não na URL) para não vazar em logs de acesso.
        'x-goog-api-key': chave,
      },
      body: JSON.stringify(corpo),
    });

    if (resposta.ok) {
      const dados = await resposta.json();
      const texto = dados?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!texto) {
        // Pode ocorrer por bloqueio de segurança ou resposta truncada.
        const motivo = dados?.candidates?.[0]?.finishReason || 'resposta vazia';
        throw new Error(`Gemini retornou resposta sem conteúdo (motivo: ${motivo}).`);
      }
      return texto;
    }

    const corpoErro = await resposta.json().catch(() => null);
    const mensagem = corpoErro?.error?.message || resposta.statusText;

    if (resposta.status === 429) {
      // Limite da camada gratuita atingido: espera e tenta de novo.
      const esperaMs =
        extrairRetryDelayMs(corpoErro) || ESPERA_BASE_MS * 2 ** (tentativa - 1);
      ultimoErro = new Error(
        `Limite de requisições da camada gratuita do Gemini atingido (HTTP 429). ${mensagem}`
      );
      if (tentativa < TENTATIVAS_MAXIMAS) {
        await aguardar(esperaMs);
        continue;
      }
    } else if (resposta.status >= 500) {
      // Instabilidade do serviço: retry com espera exponencial.
      ultimoErro = new Error(`Erro do serviço Gemini (HTTP ${resposta.status}): ${mensagem}`);
      if (tentativa < TENTATIVAS_MAXIMAS) {
        await aguardar(ESPERA_BASE_MS * 2 ** (tentativa - 1));
        continue;
      }
    } else if (resposta.status === 404) {
      // Modelo aposentado/inexistente: não adianta insistir NESTE modelo,
      // mas o próximo da lista pode existir — erro não-definitivo.
      ultimoErro = new Error(
        `Modelo "${modelo}" indisponível para esta conta (HTTP 404): ${mensagem}`
      );
      break;
    } else {
      // 400/401/403 etc.: erro de configuração ou chave — vale para qualquer
      // modelo, então interrompe tudo imediatamente.
      const erro = new Error(`Falha na chamada ao Gemini (HTTP ${resposta.status}): ${mensagem}`);
      erro.definitivo = true;
      throw erro;
    }
  }
  throw ultimoErro;
}

/**
 * Ponto único de contato do pipeline com a IA.
 *
 * GEMINI_MODELO aceita uma LISTA separada por vírgulas (ex.:
 * "gemini-3.5-flash-lite,gemini-3.1-flash-lite"): se o primeiro modelo
 * estiver congestionado (503 persistente), aposentado (404) ou com o limite
 * da camada gratuita esgotado (429), o seguinte assume. Observado na prática:
 * a disponibilidade dos modelos gratuitos oscila por modelo, então uma
 * alternativa dobra a chance de a demonstração funcionar na hora H.
 *
 * Importante: todos os modelos da lista são da camada GRATUITA do Gemini —
 * isso não é fallback para API paga, que continua não existindo aqui.
 *
 * @param {string} prompt
 * @returns {Promise<string>} texto bruto retornado pelo modelo (JSON esperado).
 */
async function chamarIa(prompt) {
  const chave = process.env.GEMINI_API_KEY;
  if (!chave) {
    throw new Error(
      'GEMINI_API_KEY não configurada. Crie uma chave gratuita em https://aistudio.google.com/apikey e preencha o arquivo .env (veja .env.example).'
    );
  }

  const modelos = (process.env.GEMINI_MODELO || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite')
    .split(',')
    .map((nome) => nome.trim())
    .filter(Boolean);

  let ultimoErro = null;
  for (const modelo of modelos) {
    try {
      return await chamarModelo(prompt, modelo, chave);
    } catch (erro) {
      if (erro.definitivo) throw erro;
      ultimoErro = erro;
      // Modelo fora do ar ou saturado: tenta o próximo da lista.
    }
  }
  throw ultimoErro;
}

module.exports = { chamarIa };
