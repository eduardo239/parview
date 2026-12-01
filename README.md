# Parview

Visualizador elegante de arquivos de dados que roda **100% no navegador**. Nenhum byte dos seus arquivos sai do dispositivo — não há servidor, analytics nem CDN de terceiros.

| Formato | Extensões | Leitor |
|---|---|---|
| Parquet | `.parquet` `.pq` | [hyparquet](https://github.com/hyparam/hyparquet) + compressores (snappy, gzip, zstd, brotli, lz4) — leitura sob demanda para arquivos grandes |
| Avro | `.avro` | leitor próprio (null, deflate, snappy, zstandard; tipos lógicos) |
| Feather v2 / Arrow IPC | `.feather` `.arrow` `.arrows` | [apache-arrow](https://github.com/apache/arrow-js) + codecs LZ4/ZSTD próprios |
| ORC | `.orc` | leitor próprio (RLE v1/v2, dicionário, zlib/snappy/lz4/zstd, struct/list/map/union) |
| CSV / TSV | `.csv` `.tsv` `.txt` | [Papa Parse](https://www.papaparse.com/) com detecção de delimitador, cabeçalho, tipos e codificação (UTF-8 / Windows-1252) |
| GeoJSON | `.geojson` | mapa SVG próprio (sem tiles externos) |
| NetCDF / HDF5 | `.nc` `.nc4` `.h5` | [netcdfjs](https://github.com/cheminfo/netcdfjs) (clássico) e [h5wasm](https://github.com/usnistgov/h5wasm) (NetCDF-4/HDF5), com convenções CF |
| JSON / JSON Lines | `.json` `.jsonl` `.ndjson` | árvore navegável + detecção automática de tabelas |
| Excel | `.xlsx` `.xlsm` | leitor próprio (várias planilhas, datas, fórmulas, strings compartilhadas) |
| Vortex | `.vortex` | WASM oficial do projeto [Vortex](https://github.com/vortex-data/vortex) (`vortex-web`), compilado no CI |

## Recursos

- Tabela virtualizada com ordenação, busca global, colunas redimensionáveis, navegação por teclado
- Conversão local: exporta a tabela (visão atual ou todas as linhas) para Parquet (Snappy/Gzip/sem compressão), CSV, TSV, Excel, JSON, JSON Lines, Arrow IPC e Feather v2
- Inspetor de linha com valores aninhados (structs, listas, mapas)
- Perfil de colunas: nulos, distintos, mín/máx/média, histogramas e valores mais frequentes
- Árvore de esquema, metadados do arquivo (row groups, stripes, codecs, chave/valor…)
- Mapa interativo para GeoJSON e mapa de calor (viridis) para variáveis NetCDF com fatiamento por dimensão
- Interface em português, inglês e espanhol (detecta o idioma do navegador; seletor no topo)
- Tema claro/escuro, layout responsivo

## Conversão

O botão **Exportar** da tabela converte os dados no próprio navegador (código em `src/export/`); nada é enviado. Cada coluna recebe um único tipo físico (booleano, int32, int64, float64, timestamp em ms, texto, binário ou JSON), e cada escritor o mapeia para o formato de destino:

- **Parquet / Arrow / Feather** mantêm os tipos; colunas aninhadas (structs, listas, mapas) são gravadas como JSON (tipo lógico `JSON` no Parquet, extensão `arrow.json` no Arrow).
- **CSV / TSV / Excel** gravam valores aninhados como texto JSON e binários em Base64. No CSV, células que começam com `=`, `+`, `-` ou `@` são neutralizadas; no Excel, todo texto é gravado como string inline, nunca como fórmula. Inteiros além de 2^53 viram texto no Excel para não perder precisão.
- **JSON / JSON Lines** gravam datas em ISO 8601 e inteiros grandes como texto.

Limitações atuais: decimais exportam como texto ou float, timestamps perdem a precisão abaixo de milissegundo, e a conversão roda na thread principal (arquivos muito grandes podem travar a aba por alguns segundos). Avro, GeoJSON, NetCDF, ORC e Vortex como destino ainda não estão disponíveis.

## Idiomas

Os textos ficam em `src/i18n/` (`pt.ts` é o dicionário de referência; `en.ts` e `es.ts` são verificados pelo TypeScript para conter todas as chaves, e um teste confere os placeholders). Para adicionar um idioma, crie um novo arquivo com o tipo `Dict` e registre-o em `src/i18n/index.ts`.

## Desenvolvimento

```bash
npm ci
npm run dev        # servidor local
npm test           # testes com arquivos reais de cada formato
npm run build      # build de produção em dist/
```

O suporte a Vortex exige compilar o leitor WASM (Rust + [wasm-pack](https://github.com/wasm-bindgen/wasm-pack)):

```bash
npm run build:vortex   # gera public/vendor/vortex/
```

Sem esse passo o app funciona normalmente e mostra uma mensagem ao abrir um `.vortex`. No GitHub Pages ele é compilado automaticamente pelo workflow de deploy.

Os arquivos de exemplo (`public/samples/`) e de teste (`tests/fixtures/`) são gerados por `scripts/make_fixtures.py` (pyarrow, fastavro, netCDF4, openpyxl, vortex-data).

## Publicação no GitHub Pages

1. Crie o repositório e faça push da branch `main`.
2. Em **Settings → Pages**, selecione **Source: GitHub Actions**.
3. O workflow `Deploy to GitHub Pages` compila o WASM do Vortex (a partir de um commit fixado e verificado), roda os testes, gera o build e publica.

## Segurança

Veja [SECURITY.md](SECURITY.md). Em resumo: processamento local, CSP restritiva sem acesso à rede externa, parsers resistentes a entrada maliciosa, actions fixadas por SHA, dependências sem scripts de instalação, CodeQL e Dependabot.
