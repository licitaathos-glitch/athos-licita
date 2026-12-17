// Converte um documento do Word (.docx ou .doc) em PDF, para a IA ler.
//
// O Gemini (no Apps Script) só lê PDF: termo de referência, edital ou anexo
// publicado em Word ficava de fora da análise sem ninguém perceber. Aqui o
// texto do Word vira um PDF simples — títulos em negrito, parágrafos, listas
// e TABELAS linha a linha ("célula | célula | célula"), que é o que importa
// para a leitura. O arquivo Word original continua anexado (serve para
// preencher modelos de proposta e declarações).
//
// .docx: mammoth (HTML, com tabelas). .doc (Word 97-2003): word-extractor
// (só o texto). Tudo em JavaScript puro — roda na Vercel sem nada instalado.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { parse } from 'node-html-parser'

export const ehWord = nome => /\.(docx|docm|doc)$/i.test(String(nome || ''))

// Reconhece pelo conteúdo também (nome sem extensão vindo do PNCP)
export function tipoWord(bytes, nome = '') {
  const n = String(nome || '').toLowerCase()
  if (/\.(docx|docm)$/.test(n)) return 'docx'
  if (/\.doc$/.test(n)) return 'doc'
  const b = bytes
  if (!b || b.length < 8) return ''
  // .doc antigo (OLE2): D0 CF 11 E0 A1 B1 1A E1
  if (b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0) return /\.(xls|ppt|msg)$/.test(n) ? '' : 'doc'
  // .docx: zip com word/document.xml logo no começo
  if (b[0] === 0x50 && b[1] === 0x4B) {
    const cabeca = Buffer.from(b.subarray(0, 4000)).toString('latin1')
    if (/word\//.test(cabeca)) return 'docx'
  }
  return ''
}

// A lista de anexos já tem a cópia em PDF deste Word?
const chave = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\.(pdf|docx?|docm)$/i, '').replace(/[^a-z0-9]+/g, ' ').trim()
export const temCopiaPdf = (lista, word) =>
  (lista || []).some(x => x.convertidoDe === word.nome || chave(x.nome) === chave(nomeConvertido(word.nome)))

// Nome do PDF gerado: "Termo de Referência.docx" → "Termo de Referência (convertido do Word).pdf"
export const nomeConvertido = nome => String(nome || 'documento').replace(/\.(docx|docm|doc)$/i, '') + ' (convertido do Word).pdf'

// ── Texto → blocos ───────────────────────────────────────────
// Cada bloco: { tipo: 'titulo' | 'par' | 'item' | 'linhaTabela' | 'espaco', texto }
function blocosDoHtml(html) {
  const raiz = parse(html, { blockTextElements: { script: false, style: false } })
  const blocos = []
  const txt = n => (n.text || '').replace(/\s+/g, ' ').trim()
  function andar(no) {
    for (const el of no.childNodes) {
      if (el.nodeType === 3) { const t = (el.text || '').replace(/\s+/g, ' ').trim(); if (t) blocos.push({ tipo: 'par', texto: t }); continue }
      if (el.nodeType !== 1) continue
      const tag = (el.tagName || '').toLowerCase()
      if (/^h[1-6]$/.test(tag)) { const t = txt(el); if (t) blocos.push({ tipo: 'titulo', texto: t }); continue }
      if (tag === 'p') { const t = txt(el); if (t) blocos.push({ tipo: 'par', texto: t }); continue }
      if (tag === 'li') { const t = txt(el); if (t) blocos.push({ tipo: 'item', texto: t }); continue }
      if (tag === 'table') {
        blocos.push({ tipo: 'espaco' })
        for (const tr of el.querySelectorAll('tr')) {
          const celulas = tr.querySelectorAll('td, th').map(c => txt(c)).filter((c, i, arr) => c || i < arr.length - 1)
          if (celulas.some(Boolean)) blocos.push({ tipo: 'linhaTabela', texto: celulas.join(' | ') })
        }
        blocos.push({ tipo: 'espaco' })
        continue
      }
      andar(el)
    }
  }
  andar(raiz)
  return blocos
}

function blocosDoTexto(texto) {
  return String(texto || '').split(/\r?\n/).map(l => l.replace(/\t+/g, ' | ').replace(/\s+/g, ' ').trim())
    .map(l => l ? { tipo: 'par', texto: l } : { tipo: 'espaco' })
}

// As fontes padrão do PDF só têm o alfabeto latino (WinAnsi). Português passa
// inteiro (á, ç, õ, º, ª, ²); o que não existe nelas vira o equivalente.
const TROCAS = { '≥': '>=', '≤': '<=', '≠': '<>', '→': '->', '←': '<-', '✓': 'v', '✔': 'v', '✗': 'x', '☐': '[ ]', '☒': '[x]', '■': '-', '▪': '-', '●': '-', '○': 'o', '\u2010': '-', '\u2011': '-', '\u2212': '-', '\u00AD': '' }
const EXTRAS_WINANSI = new Set('–—‘’‚“”„•…€™†‡ˆ‰Š‹ŒŽšœžŸƒ˜›'.split(''))
function limpar(t) {
  let s = ''
  for (const ch of String(t || '')) {
    if (TROCAS[ch] !== undefined) { s += TROCAS[ch]; continue }
    const c = ch.codePointAt(0)
    if ((c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF) || EXTRAS_WINANSI.has(ch)) s += ch
    else if (c === 0x09) s += ' '
    else s += ' '
  }
  return s.replace(/ {2,}/g, ' ')
}

async function montarPdf(blocos, titulo) {
  const pdf = await PDFDocument.create()
  const fonte = await pdf.embedFont(StandardFonts.Helvetica)
  const negrito = await pdf.embedFont(StandardFonts.HelveticaBold)
  const L = 595.28, A = 841.89, M = 50, larg = L - 2 * M
  let pag = pdf.addPage([L, A]), y = A - M

  const novaPagina = () => { pag = pdf.addPage([L, A]); y = A - M }
  const quebrar = (texto, f, tam, largura) => {
    const linhas = []
    for (const paragrafo of texto.split('\n')) {
      let atual = ''
      for (const palavra of paragrafo.split(' ')) {
        const tent = atual ? atual + ' ' + palavra : palavra
        if (f.widthOfTextAtSize(tent, tam) <= largura) { atual = tent; continue }
        if (atual) linhas.push(atual)
        // palavra maior que a linha: corta
        let p = palavra
        while (f.widthOfTextAtSize(p, tam) > largura && p.length > 1) {
          let k = p.length
          while (k > 1 && f.widthOfTextAtSize(p.slice(0, k), tam) > largura) k--
          linhas.push(p.slice(0, k)); p = p.slice(k)
        }
        atual = p
      }
      linhas.push(atual)
    }
    return linhas
  }
  const escrever = (texto, { f = fonte, tam = 9.5, recuo = 0, cor = rgb(0, 0, 0), antes = 0, depois = 3 } = {}) => {
    y -= antes
    for (const linha of quebrar(limpar(texto), f, tam, larg - recuo)) {
      if (y - tam < M) novaPagina()
      pag.drawText(linha, { x: M + recuo, y: y - tam, size: tam, font: f, color: cor })
      y -= tam * 1.3
    }
    y -= depois
  }

  escrever(titulo, { f: negrito, tam: 11, depois: 2 })
  escrever('Cópia em PDF gerada pela Athos Licita a partir do arquivo Word, para leitura da IA. O original continua anexado.',
    { tam: 7.5, cor: rgb(0.4, 0.4, 0.4), depois: 10 })

  for (const b of blocos) {
    if (b.tipo === 'espaco') { y -= 4; continue }
    if (b.tipo === 'titulo') escrever(b.texto, { f: negrito, tam: 10.5, antes: 4, depois: 4 })
    else if (b.tipo === 'item') escrever('• ' + b.texto, { recuo: 10 })
    else if (b.tipo === 'linhaTabela') escrever(b.texto, { tam: 8.5, recuo: 6, depois: 2 })
    else escrever(b.texto)
  }
  return Buffer.from(await pdf.save())
}

// Devolve { ok, bytes, nome, paginas? } ou { ok: false, erro }
export async function wordParaPdf(bytes, nome = '') {
  const tipo = tipoWord(bytes, nome)
  if (!tipo) return { ok: false, erro: 'não é um arquivo do Word' }
  let blocos
  try {
    if (tipo === 'docx') {
      const mammoth = (await import('mammoth')).default
      const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) })
      blocos = blocosDoHtml(value || '')
    } else {
      const WordExtractor = (await import('word-extractor')).default
      const doc = await new WordExtractor().extract(Buffer.from(bytes))
      blocos = blocosDoTexto([doc.getBody(), doc.getFootnotes?.(), doc.getEndnotes?.()].filter(Boolean).join('\n'))
    }
  } catch (e) {
    return { ok: false, erro: 'não consegui ler o Word (' + (e.message || e) + ')' }
  }
  const temTexto = blocos.some(b => b.texto && b.texto.trim())
  if (!temTexto) return { ok: false, erro: 'o Word não tem texto (pode ser só imagem)' }
  try {
    const pdf = await montarPdf(blocos, String(nome || 'Documento').replace(/\.(docx|docm|doc)$/i, ''))
    return { ok: true, bytes: pdf, nome: nomeConvertido(nome || 'documento.docx') }
  } catch (e) {
    return { ok: false, erro: 'não consegui gerar o PDF (' + e.message + ')' }
  }
}
