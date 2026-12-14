/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // node-unrar-js lê o unrar.wasm do disco: fica fora do bundle e o .wasm
    // vai junto no pacote da função que abre .rar/.zip
    serverComponentsExternalPackages: ['node-unrar-js', 'unpdf'],
    outputFileTracingIncludes: {
      '/api/licitacoes/descompactar': ['./node_modules/node-unrar-js/esm/js/unrar.wasm', './node_modules/node-unrar-js/dist/js/unrar.wasm'],
      '/api/licitacoes/anexar-pncp': ['./node_modules/node-unrar-js/esm/js/unrar.wasm', './node_modules/node-unrar-js/dist/js/unrar.wasm'],
    },
  },
}
export default nextConfig
