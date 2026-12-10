import { NextResponse } from 'next/server'
import { chamarGAS } from '@/lib/gas'
import { getUsuarioFromReq, podeAcessarMenu } from '@/lib/auth'
import { gruposNoTexto } from '@/lib/gruposEdital'

export const maxDuration = 60
export const runtime = 'nodejs'

// Lê os PDFs anexados (termo de referência e edital primeiro) e descobre o
// grupo/lote de cada item pela tabela do próprio documento.
// Corpo: { arquivos: [{ id, nome }], itens: [{ numero, quantidade, valorUnitarioRef }] }
// Resposta: { sucesso, mapa: { "1": "1", ... }, cobertos, total, grupos, lidos }
const prioridade = nome => {
  const n = String(nome || '').toLowerCase()
  if (/termo\s*de\s*refer|termo_de_refer|\btr\b/.test(n)) return 0
  if (/edital/.test(n)) return 1
  if (/anexo\s*i\b|apenso/.test(n)) return 2
  if (/minuta|contrato|declara|modelo|proposta/.test(n)) return 9
  return 5
}

async function textoDoPdf(base64) {
  const { extractText, getDocumentProxy } = await import('unpdf')
  const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(base64, 'base64')))
  const { text } = await extractText(pdf, { mergePages: true })
  return String(text || '')
}

export async function POST(req) {
  const inicio = Date.now()
  const resta = () => 54000 - (Date.now() - inicio)
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso ao módulo.' }, { status: 403 })
  try {
    const { arquivos = [], itens = [] } = await req.json()
    const total = itens.filter(it => parseInt(it.numero, 10)).length
    if (!total) return NextResponse.json({ sucesso: false, erro: 'Sem itens.' })
    const pdfs = arquivos
      .filter(a => a && a.id && /\.pdf$/i.test(a.nome || ''))
      .sort((a, b) => prioridade(a.nome) - prioridade(b.nome))
      .filter(a => prioridade(a.nome) < 9)
      .slice(0, 4)
    if (!pdfs.length) return NextResponse.json({ sucesso: false, erro: 'Nenhum PDF do edital ou do termo de referência anexado.' })

    const mapa = {}
    const lidos = [], falhas = []
    // dois de cada vez; para assim que todos os itens tiverem grupo
    for (let k = 0; k < pdfs.length && resta() > 12000; k += 2) {
      const lote = pdfs.slice(k, k + 2)
      const res = await Promise.all(lote.map(async a => {
        try {
          const r = await chamarGAS({ action: 'baixarArquivoDrive', driveFileId: a.id }, Math.min(30, Math.floor(resta() / 1000) - 8))
          if (!r?.ok || !r.base64) throw new Error(r?.erro || 'não baixou do Drive')
          const texto = await textoDoPdf(r.base64)
          if (texto.replace(/\s/g, '').length < 200) throw new Error('PDF sem texto (escaneado)')
          return { a, achado: gruposNoTexto(texto, itens) }
        } catch (e) { falhas.push(`${a.nome}: ${e.message}`); return null }
      }))
      for (const x of res) {
        if (!x) continue
        lidos.push(x.a.nome)
        for (const [n, g] of Object.entries(x.achado.mapa)) if (!mapa[n]) mapa[n] = g
      }
      if (Object.keys(mapa).length >= total) break
    }
    const grupos = [...new Set(Object.values(mapa))].sort((a, b) => (parseInt(a) || 0) - (parseInt(b) || 0))
    return NextResponse.json({ sucesso: true, mapa, cobertos: Object.keys(mapa).length, total, grupos, lidos, falhas })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}
