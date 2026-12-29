/**
 * Cartões de indicadores da conferência. Clicar em um cartão aplica o filtro
 * de status correspondente — os indicadores são, ao mesmo tempo, resumo e
 * navegação.
 */

const CARTOES = [
  { chave: 'todos', rotulo: 'Extraídos' },
  { chave: 'pendente', rotulo: 'Pendentes' },
  { chave: 'inconsistente', rotulo: 'Inconsistentes' },
  { chave: 'aprovado', rotulo: 'Aprovados' },
  { chave: 'rejeitado', rotulo: 'Rejeitados' },
];

export default function Indicadores({ registros, filtro, aoFiltrar }) {
  const contagem = {
    todos: registros.length,
    pendente: registros.filter((r) => r.status === 'pendente').length,
    inconsistente: registros.filter((r) => r.status === 'inconsistente').length,
    aprovado: registros.filter((r) => r.status === 'aprovado').length,
    rejeitado: registros.filter((r) => r.status === 'rejeitado').length,
  };

  return (
    <div className="indicadores">
      {CARTOES.map((cartao) => (
        <button
          key={cartao.chave}
          type="button"
          onClick={() => aoFiltrar(cartao.chave)}
          className={`indicador indicador--${cartao.chave} ${
            filtro === cartao.chave ? 'indicador--ativo' : ''
          }`}
        >
          <span className="indicador__valor">{contagem[cartao.chave]}</span>
          <span className="indicador__rotulo">{cartao.rotulo}</span>
        </button>
      ))}
    </div>
  );
}
