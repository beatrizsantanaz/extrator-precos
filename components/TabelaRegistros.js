/**
 * Tabela editável de conferência dos registros extraídos.
 *
 * Decisões de interação:
 *  - Edição direta nas células (código, nome, variação, preço): quem confere
 *    corrige na hora, sem modal. A edição de preço aceita o formato
 *    brasileiro ("1.234,56") e é confirmada ao sair do campo.
 *  - Editar um registro NÃO o aprova: aprovar continua sendo um clique
 *    consciente e separado — princípio da conferência humana explícita.
 *  - Registros inconsistentes têm destaque visual (borda e fundo) e exibem o
 *    motivo, para o revisor saber O QUE verificar no PDF ao lado.
 */

import { useState } from 'react';

const ROTULO_STATUS = {
  pendente: 'Pendente',
  inconsistente: 'Inconsistente',
  aprovado: 'Aprovado',
  rejeitado: 'Rejeitado',
};

function formatarPreco(valor) {
  if (valor === null || valor === undefined) return '';
  return valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Converte "1.234,56" / "1234.56" em número; string vazia vira null. */
function interpretarPreco(texto) {
  const limpo = texto.replace(/[R$\s]/gi, '');
  if (limpo === '') return { valor: null, valido: true };
  const numero = parseFloat(limpo.replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(numero) ? { valor: numero, valido: true } : { valor: null, valido: false };
}

function CampoEditavel({ valor, aoConfirmar, numerico, placeholder }) {
  // Estado local para digitação fluida; o commit acontece no blur.
  const [texto, setTexto] = useState(valor ?? '');
  return (
    <input
      type="text"
      value={texto}
      placeholder={placeholder}
      onChange={(evento) => setTexto(evento.target.value)}
      onBlur={() => aoConfirmar(texto)}
      onKeyDown={(evento) => evento.key === 'Enter' && evento.target.blur()}
      className={`campo-editavel ${numerico ? 'campo-editavel--numerico' : ''}`}
    />
  );
}

function LinhaRegistro({ registro, aoAtualizar, aoMudarStatus, aoIrParaPagina }) {
  const [precoInvalido, setPrecoInvalido] = useState(false);
  const semPrecoJustificado =
    registro.flags.includes('sob_consulta') ||
    registro.flags.includes('indisponivel') ||
    registro.flags.includes('descontinuado');

  return (
    <tr className={`linha-registro linha-registro--${registro.status}`}>
      <td className="celula celula--codigo">
        <CampoEditavel
          valor={registro.codigo}
          placeholder="—"
          aoConfirmar={(texto) => aoAtualizar(registro.id, { codigo: texto.trim() || null })}
        />
      </td>
      <td className="celula celula--produto">
        <CampoEditavel
          valor={registro.nome}
          placeholder="nome do produto"
          aoConfirmar={(texto) => aoAtualizar(registro.id, { nome: texto.trim() || null })}
        />
        {registro.tipo === 'promocao' && (
          <span className="selo selo--promocao">
            promoção{registro.validade ? ` ${registro.validade}` : ''}
          </span>
        )}
      </td>
      <td className="celula celula--variacao">
        <CampoEditavel
          valor={registro.variacao}
          placeholder="—"
          aoConfirmar={(texto) => aoAtualizar(registro.id, { variacao: texto.trim() || null })}
        />
      </td>
      <td className="celula celula--grade">
        <CampoEditavel
          valor={registro.colunaPreco}
          placeholder="—"
          aoConfirmar={(texto) => aoAtualizar(registro.id, { colunaPreco: texto.trim() || null })}
        />
      </td>
      <td className="celula celula--preco">
        <CampoEditavel
          valor={formatarPreco(registro.preco)}
          placeholder={semPrecoJustificado ? registro.precoTexto || 'sob consulta' : 'R$'}
          numerico
          aoConfirmar={(texto) => {
            const { valor, valido } = interpretarPreco(texto);
            setPrecoInvalido(!valido);
            if (valido) aoAtualizar(registro.id, { preco: valor });
          }}
        />
        {precoInvalido && <p className="celula__aviso">valor não reconhecido</p>}
        {registro.precoOriginal !== null && registro.precoOriginal !== undefined && (
          <p className="celula__preco-original">R$ {formatarPreco(registro.precoOriginal)}</p>
        )}
      </td>
      <td className="celula celula--origem">
        <button
          type="button"
          onClick={() => aoIrParaPagina(registro.pagina)}
          title="Abrir a página no PDF"
          className="botao-pagina"
        >
          p. {registro.pagina}
        </button>
        <p className="celula__metodo">{registro.metodoExtracao}</p>
      </td>
      <td className="celula celula--status">
        <span className={`selo selo--${registro.status}`}>{ROTULO_STATUS[registro.status]}</span>
        {registro.observacoes.length > 0 && (
          <ul className="observacoes">
            {registro.observacoes.map((observacao, indice) => (
              <li key={indice}>{observacao}</li>
            ))}
          </ul>
        )}
      </td>
      <td className="celula celula--acoes">
        <div className="acoes-registro">
          {registro.status !== 'aprovado' && (
            <button
              type="button"
              onClick={() => aoMudarStatus(registro.id, 'aprovado')}
              title="Aprovar registro"
              className="botao botao--aprovar"
            >
              Aprovar
            </button>
          )}
          {registro.status !== 'rejeitado' ? (
            <button
              type="button"
              onClick={() => aoMudarStatus(registro.id, 'rejeitado')}
              title="Rejeitar registro"
              className="botao botao--contorno"
            >
              Rejeitar
            </button>
          ) : (
            <button
              type="button"
              onClick={() => aoMudarStatus(registro.id, 'pendente')}
              title="Retornar para pendente"
              className="botao botao--contorno"
            >
              Restaurar
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

export default function TabelaRegistros({ registros, aoAtualizar, aoMudarStatus, aoIrParaPagina }) {
  if (registros.length === 0) {
    return <p className="tabela-vazia">Nenhum registro neste filtro.</p>;
  }

  return (
    <div className="tabela-container">
      <table className="tabela-registros">
        <thead>
          <tr>
            <th>Código</th>
            <th>Produto</th>
            <th>Variação</th>
            <th>Grade</th>
            <th className="coluna-preco">Preço (R$)</th>
            <th>Origem</th>
            <th>Status / Observações</th>
            <th>Ações</th>
          </tr>
        </thead>
        <tbody>
          {registros.map((registro) => (
            <LinhaRegistro
              key={registro.id}
              registro={registro}
              aoAtualizar={aoAtualizar}
              aoMudarStatus={aoMudarStatus}
              aoIrParaPagina={aoIrParaPagina}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
