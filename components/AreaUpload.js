/**
 * Área de upload com suporte a arrastar e soltar.
 *
 * A validação aqui (extensão/tipo e tamanho) é apenas experiência de uso:
 * feedback imediato sem ida ao servidor. A validação que vale é a do
 * servidor, que confere a assinatura binária do arquivo — regras no cliente
 * podem ser contornadas.
 */

import { useRef, useState } from 'react';

const TAMANHO_MAXIMO_MB = 20;

export default function AreaUpload({ aoSelecionar, desabilitado }) {
  const inputRef = useRef(null);
  const [arrastando, setArrastando] = useState(false);
  const [erro, setErro] = useState(null);

  function validarESelecionar(arquivo) {
    setErro(null);
    if (!arquivo) return;
    const ehPdf =
      arquivo.type === 'application/pdf' || arquivo.name.toLowerCase().endsWith('.pdf');
    if (!ehPdf) {
      setErro('Apenas arquivos PDF são aceitos.');
      return;
    }
    if (arquivo.size > TAMANHO_MAXIMO_MB * 1024 * 1024) {
      setErro(`O arquivo excede o limite de ${TAMANHO_MAXIMO_MB} MB.`);
      return;
    }
    if (arquivo.size === 0) {
      setErro('O arquivo está vazio.');
      return;
    }
    aoSelecionar(arquivo);
  }

  const classes = [
    'area-upload',
    arrastando ? 'area-upload--arrastando' : '',
    desabilitado ? 'area-upload--desabilitada' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="upload-container">
      <div
        role="button"
        tabIndex={0}
        aria-label="Enviar PDF da tabela de preços"
        className={classes}
        onClick={() => !desabilitado && inputRef.current?.click()}
        onKeyDown={(evento) => {
          if ((evento.key === 'Enter' || evento.key === ' ') && !desabilitado) {
            inputRef.current?.click();
          }
        }}
        onDragOver={(evento) => {
          evento.preventDefault();
          if (!desabilitado) setArrastando(true);
        }}
        onDragLeave={() => setArrastando(false)}
        onDrop={(evento) => {
          evento.preventDefault();
          setArrastando(false);
          if (!desabilitado) validarESelecionar(evento.dataTransfer.files?.[0]);
        }}
      >
        <div className="area-upload__icone">📄</div>
        <p className="area-upload__titulo">Arraste o PDF da tabela de preços até aqui</p>
        <p className="area-upload__dica">
          ou <span className="area-upload__link">clique para selecionar</span> — máximo{' '}
          {TAMANHO_MAXIMO_MB} MB
        </p>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="area-upload__input"
          onChange={(evento) => {
            validarESelecionar(evento.target.files?.[0]);
            evento.target.value = '';
          }}
        />
      </div>
      {erro && (
        <p className="upload-erro" role="alert">
          {erro}
        </p>
      )}
    </div>
  );
}
