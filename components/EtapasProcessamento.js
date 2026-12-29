/**
 * Linha do tempo das etapas do processamento, alimentada pelos eventos NDJSON
 * que a rota /api/processar emite em tempo real. Dá transparência ao usuário
 * sobre o que o pipeline está fazendo (análise, OCR, chamadas de IA...).
 */

export default function EtapasProcessamento({ etapas, analise }) {
  return (
    <div className="cartao-etapas">
      <h2 className="cartao-etapas__titulo">Processando documento…</h2>
      <ol className="lista-etapas">
        {etapas.map((etapa, indice) => {
          const atual = indice === etapas.length - 1;
          return (
            <li key={indice} className={`etapa ${atual ? 'etapa--atual' : 'etapa--concluida'}`}>
              {atual ? (
                <span className="etapa__spinner" aria-label="em andamento" />
              ) : (
                <span className="etapa__check">✓</span>
              )}
              <span className="etapa__texto">{etapa}</span>
            </li>
          );
        })}
      </ol>
      {analise && (
        <p className="cartao-etapas__resumo">
          {analise.totalPaginas} página(s):{' '}
          {analise.paginasTextuais.length > 0 && (
            <>texto nativo — {analise.paginasTextuais.join(', ')}</>
          )}
          {analise.paginasDigitalizadas.length > 0 && (
            <>
              {analise.paginasTextuais.length > 0 && '; '}
              digitalizada(s), via OCR — {analise.paginasDigitalizadas.join(', ')}
            </>
          )}
        </p>
      )}
    </div>
  );
}
