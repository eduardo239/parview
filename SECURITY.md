# Segurança

## Modelo

O Parview é um site estático. Os arquivos são lidos com a File API e processados apenas na memória da aba; nada é enviado pela rede.

## Medidas

**No navegador**
- Content-Security-Policy (via `<meta>`, pois o GitHub Pages não permite cabeçalhos customizados):
  `default-src 'none'`, scripts só da própria origem (+ `'wasm-unsafe-eval'` para os módulos WebAssembly), `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`. Qualquer conexão a outro domínio é bloqueada pelo navegador.
- `referrer` desativado; nenhum script, fonte, imagem ou mapa de terceiros.
- Todo conteúdo do arquivo é renderizado como texto pelo React — não há `innerHTML`/`dangerouslySetInnerHTML`.
- O mapa GeoJSON é desenhado localmente em SVG (sem servidores de tiles).
- XML de planilhas é lido por um tokenizador próprio que ignora DTDs e entidades externas (sem XXE / "billion laughs").
- Limites contra arquivos maliciosos: tamanho máximo do arquivo (2 GB), do conteúdo descompactado do XLSX (512 MB), de cada buffer descompactado (1 GB), de células e de linhas materializadas.
- Exportação CSV usa `escapeFormulae` (proteção contra *CSV/formula injection*).

**Na cadeia de build**
- Actions fixadas por SHA de commit; `permissions` mínimas por job; `persist-credentials: false`.
- `npm ci --ignore-scripts` + `.npmrc` com `ignore-scripts=true`; `npm audit signatures` e `npm audit` no CI.
- WASM do Vortex compilado do código-fonte oficial a partir de tag **e** commit verificados; `wasm-pack` baixado com checksum SHA-256 conferido.
- CodeQL (JS/TS e workflows), Dependency Review em PRs e Dependabot com período de espera de 7 dias.

**Limitações conhecidas**
- `frame-ancestors` não funciona em `<meta>`; o GitHub Pages não envia `X-Frame-Options`. Como o app não tem sessão nem ações sensíveis, o risco de clickjacking é baixo.

## Reportar vulnerabilidades

Use **Security → Report a vulnerability** (GitHub Private Vulnerability Reporting) neste repositório. Não abra issues públicas para falhas de segurança.
