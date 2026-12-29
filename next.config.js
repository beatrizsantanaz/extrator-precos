/**
 * Configuração do Next.js.
 *
 * `serverExternalPackages` impede que o bundler do Next tente empacotar
 * bibliotecas nativas/pesadas usadas apenas no servidor (OCR, renderização
 * de PDF e geração de planilha). Elas são carregadas em tempo de execução
 * direto do node_modules, o que evita erros de build com binários nativos.
 */
const nextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ['tesseract.js', 'pdfjs-dist', '@napi-rs/canvas', 'exceljs'],
};

module.exports = nextConfig;
