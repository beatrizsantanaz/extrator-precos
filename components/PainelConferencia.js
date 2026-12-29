/**
 * Tela de conferência: PDF original à esquerda, dados extraídos à direita.
 *
 * A conferência é organizada POR PÁGINA: as abas de página filtram a tabela
 * e, ao mesmo tempo, navegam o visualizador até a página correspondente —
 * o revisor compara uma página do documento por vez com os registros dela,
 * sem se perder em listas longas.
 *
 * O PDF é exibido no visualizador nativo do navegador via <iframe> com uma
 * object URL criada no cliente — o arquivo nunca precisa voltar do servidor
 * (que não o persiste).
 */

import { useState } from 'react';
import Indicadores from './Indicadores';
import TabelaRegistros from './TabelaRegistros';

export default function PainelConferencia({
  urlPdf,
  nomeArquivo,
  registros,
  aoAtualizar,
  aoMudarStatus,
  aoAprovarValidosEmLote,
  aoExportar,
  exportando,
  erroExportacao,
  aoReiniciar,
}) {
  const [filtro, setFiltro] = useState('todos');
  // 'todas' ou o número de uma página específica.
  const [filtroPagina, setFiltroPagina] = useState('todas');
  const [paginaPdf, setPaginaPdf] = useState(1);
  // Contador usado como `key` do iframe: força a remontagem mesmo quando a
  // página de destino é a mesma (o navegador ignora mudança apenas de hash).
  const [versaoVisualizador, setVersaoVisualizador] = useState(0);

  const paginas = [...new Set(registros.map((registro) => registro.pagina))].sort((a, b) => a - b);

  const filtrados = registros.filter(
    (registro) =>
      (filtro === 'todos' || registro.status === filtro) &&
      (filtroPagina === 'todas' || registro.pagina === filtroPagina)
  );

  // A aprovação em lote respeita o recorte atual: com uma página selecionada,
  // aprova apenas os pendentes daquela página — reforça a revisão página a página.
  const pendentesNoRecorte = registros.filter(
    (registro) =>
      registro.status === 'pendente' &&
      (filtroPagina === 'todas' || registro.pagina === filtroPagina)
  ).length;
  const aprovados = registros.filter((registro) => registro.status === 'aprovado').length;

  function irParaPagina(numero) {
    setPaginaPdf(numero);
    setVersaoVisualizador((v) => v + 1);
  }

  function selecionarPagina(valor) {
    setFiltroPagina(valor);
    if (valor !== 'todas') irParaPagina(valor);
  }

  return (
    <div className="painel-conferencia">
      {/* PDF original à esquerda */}
      <section className="painel-pdf">
        <header className="painel-pdf__cabecalho">
          <h2 className="painel-pdf__nome" title={nomeArquivo}>
            📄 {nomeArquivo}
          </h2>
          <button type="button" onClick={aoReiniciar} className="botao botao--contorno">
            Novo documento
          </button>
        </header>
        <iframe
          key={versaoVisualizador}
          src={`${urlPdf}#page=${paginaPdf}`}
          title="Documento original"
          className="painel-pdf__visualizador"
        />
      </section>

      {/* Dados extraídos à direita */}
      <section className="painel-dados">
        <Indicadores registros={registros} filtro={filtro} aoFiltrar={setFiltro} />

        {/* Abas de página: filtram a tabela e navegam o PDF */}
        <nav className="abas-pagina" aria-label="Conferência por página">
          <button
            type="button"
            onClick={() => selecionarPagina('todas')}
            className={`aba-pagina ${filtroPagina === 'todas' ? 'aba-pagina--ativa' : ''}`}
          >
            Todas as páginas
          </button>
          {paginas.map((numero) => {
            const pendentesPagina = registros.filter(
              (registro) =>
                registro.pagina === numero &&
                (registro.status === 'pendente' || registro.status === 'inconsistente')
            ).length;
            return (
              <button
                key={numero}
                type="button"
                onClick={() => selecionarPagina(numero)}
                className={`aba-pagina ${filtroPagina === numero ? 'aba-pagina--ativa' : ''}`}
                title={`${pendentesPagina} registro(s) por revisar nesta página`}
              >
                Página {numero}
                {pendentesPagina > 0 && <span className="aba-pagina__pendencia">{pendentesPagina}</span>}
              </button>
            );
          })}
        </nav>

        <div className="barra-acoes">
          <button
            type="button"
            disabled={pendentesNoRecorte === 0}
            onClick={() => aoAprovarValidosEmLote(filtroPagina)}
            title="Aprova os registros pendentes sem inconsistências (da página selecionada, ou de todas)"
            className="botao botao--aprovar"
          >
            Aprovar válidos{filtroPagina !== 'todas' ? ` da página ${filtroPagina}` : ' em lote'} (
            {pendentesNoRecorte})
          </button>
          <button
            type="button"
            disabled={aprovados === 0 || exportando}
            onClick={() => aoExportar('xlsx')}
            className="botao botao--primario"
          >
            {exportando ? 'Gerando…' : `Exportar XLSX (${aprovados})`}
          </button>
          <button
            type="button"
            disabled={aprovados === 0 || exportando}
            onClick={() => aoExportar('pdf')}
            className="botao botao--contorno"
          >
            Exportar PDF
          </button>
          {erroExportacao && <span className="barra-acoes__erro">{erroExportacao}</span>}
        </div>

        <div className="painel-dados__tabela">
          <TabelaRegistros
            registros={filtrados}
            aoAtualizar={aoAtualizar}
            aoMudarStatus={aoMudarStatus}
            aoIrParaPagina={irParaPagina}
          />
        </div>
      </section>
    </div>
  );
}
