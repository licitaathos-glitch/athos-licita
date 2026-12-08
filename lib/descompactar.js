// Abre .rar e .zip no servidor e devolve os arquivos de dentro.
//
// Órgãos às vezes publicam o edital compactado ("EDITAL N 71-2026 ... .rar").
// A IA (Gemini, no Apps Script) só lê PDF, então o compactado precisa ser
// aberto antes: os arquivos de dentro viram anexos próprios da licitação.
//
// RAR: node-unrar-js (unrar oficial compilado em WebAssembly — roda na Vercel
// sem binário instalado; lê RAR4 e RAR5). ZIP: fflate (JavaScript puro).
import fs from 'fs'
import path from 'path'
import { unzipSync } from 'fflate'

const LIMITE_ARQUIVO = 25 * 1024 * 1024   // mesmo limite dos anexos manuais
const LIMITE_TOTAL = 80 * 1024 * 1024     // proteção contra "zip bomba"
const MAX_ARQUIVOS = 30
const MAX_NIVEIS = 2                      // um .zip dentro do .rar ainda é aberto

// .docx, .xlsx, .odt etc. também são zip por dentro — esses NÃO são abertos
const ZIP_DE_ESCRITORIO = /\.(docx|docm|xlsx|xlsm|pptx|odt|ods|odp|epub|jar|apk)$/i

export function tipoCompactado(bytes, nome = '') {
  const b = bytes
  if (b && b.length > 7 && b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21 && b[4] === 0x1a && b[5] === 0x07) return 'rar'
  if (b && b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    if (ZIP_DE_ESCRITORIO.test(String(nome || ''))) return ''
    // Sem nome confiável: documento do Office/LibreOffice começa com
    // "[Content_Types].xml", "_rels/", "docProps/" ou "mimetype"
    const cabeca = Buffer.from(b.subarray(0, 200)).toString('latin1')
    if (/\[Content_Types\]\.xml|_rels\/|docProps\/|word\/|xl\/|mimetypeapplication/.test(cabeca)) return ''
    return 'zip'
  }
  return ''
}

export const ehNomeCompactado = nome => /\.(rar|zip)$/i.test(String(nome || ''))

// Lixo que vem dentro de compactados feitos no Mac/Windows
function ehLixo(caminho) {
  const n = String(caminho || '')
  const base = n.split('/').pop()
  return !base || n.startsWith('__MACOSX/') || n.includes('/__MACOSX/') || base.startsWith('._') ||
    /^(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(base)
}

let wasmCache = null
function wasmUnrar() {
  if (wasmCache) return wasmCache
  const candidatos = [
    path.join(process.cwd(), 'node_modules/node-unrar-js/esm/js/unrar.wasm'),
    path.join(process.cwd(), 'node_modules/node-unrar-js/dist/js/unrar.wasm'),
  ]
  for (const c of candidatos) {
    try { wasmCache = fs.readFileSync(c); return wasmCache } catch {}
  }
  throw new Error('componente de leitura de RAR não encontrado no servidor')
}

async function abrirRar(bytes) {
  const { createExtractorFromData } = await import('node-unrar-js')
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const wasmBinary = wasmUnrar()
  const extrator = await createExtractorFromData({
    data: ab,
    wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength),
  })
  const saida = []
  let extraidos
  try {
    extraidos = extrator.extract()
  } catch (e) {
    if (/password/i.test(e.message || '')) throw new Error('o arquivo .rar tem senha')
    throw e
  }
  for (const f of extraidos.files) {
    if (f.fileHeader.flags.directory || !f.extraction) continue
    saida.push({ caminho: f.fileHeader.name.replace(/\\/g, '/'), bytes: Buffer.from(f.extraction) })
  }
  return saida
}

function abrirZip(bytes) {
  const lista = unzipSync(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  return Object.entries(lista)
    .filter(([caminho]) => !caminho.endsWith('/'))
    .map(([caminho, conteudo]) => ({ caminho, bytes: Buffer.from(conteudo) }))
}

// Nome de zip antigo do Windows vem em CP437/Latin-1 e chega com "Ã§" no
// lugar de "ç". Quando a decodificação UTF-8 deixou o caractere de erro,
// tenta reler como Latin-1.
function consertarNome(nome) {
  if (!/�/.test(nome)) return nome
  try { return Buffer.from(nome, 'latin1').toString('utf8').includes('�') ? nome.replace(/�/g, '_') : nome } catch { return nome }
}

export function mimeDoNome(nome) {
  const ext = String(nome).toLowerCase().split('.').pop()
  return ({
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    odt: 'application/vnd.oasis.opendocument.text',
    ods: 'application/vnd.oasis.opendocument.spreadsheet',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
    txt: 'text/plain', csv: 'text/csv',
  })[ext] || 'application/octet-stream'
}

// Devolve [{ nome, bytes, mimeType }] — PDFs primeiro (são os que a IA lê),
// e entre eles edital e termo de referência na frente.
export async function descompactar(bytes, nome = '') {
  const tipo = tipoCompactado(bytes, nome)
  if (!tipo) throw new Error('o arquivo não é .rar nem .zip')

  const resultado = []
  let total = 0
  const ignorados = []

  async function abrir(conteudo, t, nivel) {
    const itens = t === 'rar' ? await abrirRar(conteudo) : abrirZip(conteudo)
    for (const it of itens) {
      if (ehLixo(it.caminho)) continue
      const interno = tipoCompactado(it.bytes, it.caminho)
      if (interno && nivel < MAX_NIVEIS) { await abrir(it.bytes, interno, nivel + 1); continue }
      const base = consertarNome(it.caminho.split('/').pop())
      if (it.bytes.length > LIMITE_ARQUIVO) { ignorados.push(`${base} (acima de 25 MB)`); continue }
      total += it.bytes.length
      if (total > LIMITE_TOTAL) throw new Error('o conteúdo descompactado passa de 80 MB')
      if (resultado.length >= MAX_ARQUIVOS) { ignorados.push(base); continue }
      resultado.push({ nome: base, bytes: it.bytes, mimeType: mimeDoNome(base) })
    }
  }
  await abrir(bytes, tipo, 1)

  // Mesmo nome em pastas diferentes: numera para não sobrescrever
  const vistos = {}
  resultado.forEach(r => {
    const k = r.nome.toLowerCase()
    if (vistos[k]) { vistos[k]++; r.nome = r.nome.replace(/(\.[^.]+)?$/, m => ` (${vistos[k]})${m}`) } else vistos[k] = 1
  })

  const peso = n => {
    const s = n.toLowerCase()
    if (!/\.pdf$/.test(s)) return 9
    if (/edital/.test(s)) return 0
    if (/termo\s*de\s*refer|termo_de_refer|\btr\b/.test(s)) return 1
    return 5
  }
  resultado.sort((a, b) => peso(a.nome) - peso(b.nome))
  return { arquivos: resultado, ignorados, tipo }
}
