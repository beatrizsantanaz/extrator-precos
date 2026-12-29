/**
 * Página única do MVP: upload → processamento → conferência → exportação.
 *
 * DECISÃO ARQUITETURAL — estado no cliente, sem banco de dados: o objetivo
 * do MVP é validar a viabilidade da extração e o fluxo de conferência. O
 * estado da sessão (registros, edições, aprovações) vive em memória no
 * navegador e morre ao recarregar a página. Em produção seriam necessários:
 * persistência dos documentos e das conferências, histórico/versionamento de
 * tabelas de preços, registro de quem aprovou o quê (trilha de auditoria) e
 * autenticação/controle de acesso — nada disso é pré-requisito para validar
 * a hipótese central de automação.
 *
 * O consumo da rota de processamento é feito por streaming: os eventos NDJSON
 * são lidos linha a linha conforme chegam, alimentando a tela de progresso.
 */

import Head from 'next/head';
import { useEffect, useRef, useState } from 'react';
import AreaUpload from '../components/AreaUpload';
import EtapasProcessamento from '../components/EtapasProcessamento';
import PainelConferencia from '../components/PainelConferencia';

export default function PaginaPrincipal() {
  // fase: 'upload' | 'processando' | 'conferencia'
  const [fase, setFase] = useState('upload');
  const [etapas, setEtapas] = useState([]);
  const [analise, setAnalise] = useState(null);
  const [erro, setErro] = useState(null);
  const [registros, setRegistros] = useState([]);
  const [resumo, setResumo] = useState(null);
  const [urlPdf, setUrlPdf] = useState(null);
  const [exportando, setExportando] = useState(false);
  const [erroExportacao, setErroExportacao] = useState(null);
  const urlPdfRef = useRef(null);

  // Libera a object URL do PDF anterior ao desmontar/trocar de documento.
  useEffect(() => {
    urlPdfRef.current = urlPdf;
  }, [urlPdf]);
  useEffect(() => () => {
    if (urlPdfRef.current) URL.revokeObjectURL(urlPdfRef.current);
  }, []);

  async function processarArquivo(arquivo) {
    setFase('processando');
    setErro(null);
    setEtapas(['Enviando e validando o arquivo']);
    setAnalise(null);
    setRegistros([]);
    setErroExportacao(null);

    if (urlPdfRef.current) URL.revokeObjectURL(urlPdfRef.current);
    setUrlPdf(URL.createObjectURL(arquivo));

    const corpo = new FormData();
    corpo.append('arquivo', arquivo);

    try {
      const resposta = await fetch('/api/processar', { method: 'POST', body: corpo });
      if (!resposta.ok || !resposta.body) {
        const corpoErro = await resposta.json().catch(() => null);
        throw new Error(corpoErro?.erro || `Falha no envio do arquivo (HTTP ${resposta.status}).`);
      }

      // Leitura do streaming NDJSON: eventos chegam conforme o pipeline avança.
      const leitor = resposta.body.getReader();
      const decodificador = new TextDecoder();
      let pendente = '';
      let concluido = false;

      const tratarEvento = (evento) => {
        if (evento.tipo === 'etapa') {
          setEtapas((anteriores) => [...anteriores, evento.mensagem]);
        } else if (evento.tipo === 'analise') {
          setAnalise(evento);
        } else if (evento.tipo === 'concluido') {
          concluido = true;
          setRegistros(evento.registros);
          setResumo(evento.resumo);
          setFase('conferencia');
        } else if (evento.tipo === 'erro') {
          throw new Error(evento.mensagem);
        }
      };

      for (;;) {
        const { done, value } = await leitor.read();
        if (done) break;
        pendente += decodificador.decode(value, { stream: true });
        const linhas = pendente.split('\n');
        pendente = linhas.pop();
        for (const linha of linhas) {
          if (linha.trim()) tratarEvento(JSON.parse(linha));
        }
      }
      if (pendente.trim()) tratarEvento(JSON.parse(pendente));

      if (!concluido) {
        throw new Error('O processamento terminou sem resultado. Tente novamente.');
      }
    } catch (excecao) {
      setErro(excecao.message);
      setFase('upload');
    }
  }

  function atualizarRegistro(id, campos) {
    setRegistros((anteriores) =>
      anteriores.map((registro) => (registro.id === id ? { ...registro, ...campos } : registro))
    );
  }

  function mudarStatus(id, status) {
    setRegistros((anteriores) =>
      anteriores.map((registro) => (registro.id === id ? { ...registro, status } : registro))
    );
  }

  /**
   * Aprovação em lote: apenas registros "pendente" (sem inconsistências), e
   * respeitando o recorte de página selecionado na conferência. Registros
   * inconsistentes exigem decisão individual — aprová-los em massa anularia
   * a proteção da conferência humana.
   */
  function aprovarValidosEmLote(pagina) {
    setRegistros((anteriores) =>
      anteriores.map((registro) =>
        registro.status === 'pendente' && (pagina === 'todas' || registro.pagina === pagina)
          ? { ...registro, status: 'aprovado' }
          : registro
      )
    );
  }

  async function exportarAprovados(formato) {
    setExportando(true);
    setErroExportacao(null);
    try {
      const resposta = await fetch('/api/exportar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registros, nomeArquivo: resumo?.nomeArquivo, formato }),
      });
      if (!resposta.ok) {
        const corpo = await resposta.json().catch(() => null);
        throw new Error(corpo?.erro || `Falha na exportação (HTTP ${resposta.status}).`);
      }
      const blob = await resposta.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `precos-aprovados.${formato}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (excecao) {
      setErroExportacao(excecao.message);
    } finally {
      setExportando(false);
    }
  }

  function reiniciar() {
    setFase('upload');
    setRegistros([]);
    setResumo(null);
    setErro(null);
    setEtapas([]);
    setAnalise(null);
    if (urlPdfRef.current) {
      URL.revokeObjectURL(urlPdfRef.current);
      setUrlPdf(null);
    }
  }

  return (
    <>
      <Head>
        <title>Extrator de Tabelas de Preços</title>
        <meta
          name="description"
          content="Extração assistida por IA de tabelas de preços em PDF, com conferência humana"
        />
      </Head>

      <div className="pagina">
        <header className="cabecalho-app">
          <span className="cabecalho-app__icone">⚙️</span>
          <div>
            <h1 className="cabecalho-app__titulo">Extrator de Tabelas de Preços</h1>
            <p className="cabecalho-app__subtitulo">
              Extração automática com conferência humana antes da disponibilização
            </p>
          </div>
        </header>

        {fase === 'upload' && (
          <main className="conteudo-central">
            <AreaUpload aoSelecionar={processarArquivo} />
            {erro && (
              <div role="alert" className="alerta-erro">
                <strong>Falha no processamento:</strong> {erro}
              </div>
            )}
          </main>
        )}

        {fase === 'processando' && (
          <main className="conteudo-central">
            <EtapasProcessamento etapas={etapas} analise={analise} />
          </main>
        )}

        {fase === 'conferencia' && (
          <main>
            <PainelConferencia
              urlPdf={urlPdf}
              nomeArquivo={resumo?.nomeArquivo || 'documento.pdf'}
              registros={registros}
              aoAtualizar={atualizarRegistro}
              aoMudarStatus={mudarStatus}
              aoAprovarValidosEmLote={aprovarValidosEmLote}
              aoExportar={exportarAprovados}
              exportando={exportando}
              erroExportacao={erroExportacao}
              aoReiniciar={reiniciar}
            />
          </main>
        )}
      </div>
    </>
  );
}
