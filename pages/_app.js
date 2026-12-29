/**
 * Componente raiz do Pages Router. No Next.js, folhas de estilo globais
 * (CSS puro, sem frameworks) só podem ser importadas aqui — por isso as
 * quatro folhas da pasta styles/ são carregadas neste ponto único.
 */

import '../styles/globals.css';
import '../styles/upload.css';
import '../styles/processamento.css';
import '../styles/conferencia.css';

export default function App({ Component, pageProps }) {
  return <Component {...pageProps} />;
}
