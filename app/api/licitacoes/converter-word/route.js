import { NextResponse } from 'next/server'
import { chamarGAS } from '@/lib/gas'
import { lerAba, atualizarLinha } from '@/lib/google'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu, empresasComMenu } from '@/lib/auth'
import { baixarDoDrive } from '@/lib/driveArquivo'
import { ehWord, wordParaPdf, temCopiaPdf } from '@/lib/wordParaPdf'

export const maxDuration = 60
export const runtime = 'nodejs'

// Gera a cópia em PDF de anexos do Word (.docx/.doc) que já estão no Drive.
//
// Corpo: { driveFileId, nome, empresaNome, licitacaoId? }
//  - com licitacaoId: converte TODOS os Word da licitação que ainda não têm
//    cópia em PDF e grava cada cópia logo depois do original, na própria
//    licitação (é o que a IA lê em seguida);
//  - sem licitacaoId (anexo manual, licitação ainda não salva): converte o
//    arquivo informado e devolve a cópia para a tela.
// Resposta: { sucesso, convertidos: [{ nome, url, id, convertidoDe }], anexos?, falhas }

export async function POST(req) {
  const inicio = Date.now()
  const resta = () => 55000 - (Date.now() - inicio)
  try {
    const usuario = await getUsuarioFromReq(req)
    if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
    if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso ao módulo.' }, { status: 403 })
    if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

    const b = await req.json()
    let empresaNome = b.empresaNome || ''
    let linha = null, anexos = [], alvos = []

    if (b.licitacaoId) {
      const [lics, empresas] = await Promise.all([lerAba('Licitacoes'), lerAba('Empresas')])
      linha = lics.find(l => String(l.id || '').trim() === String(b.licitacaoId).trim())
      if (!linha) return NextResponse.json({ sucesso: false, erro: 'Licitação não encontrada.' })
      const visiveis = empresasComMenu(usuario, 'licitacoes', empresas.filter(e => e.id))
      if (!visiveis.some(e => String(e.id).trim() === String(linha.empresaId || '').trim())) {
        return NextResponse.json({ sucesso: false, erro: 'Sem acesso a esta empresa.' }, { status: 403 })
      }
      empresaNome = empresaNome || linha.empresaNome || 'Geral'
      try { anexos = JSON.parse(linha.anexosJson || '[]') } catch { anexos = [] }
      if (!Array.isArray(anexos)) anexos = []
      alvos = anexos.filter(a => a.id && ehWord(a.nome) && !temCopiaPdf(anexos, a))
    } else {
      if (!b.driveFileId) return NextResponse.json({ sucesso: false, erro: 'Arquivo não informado.' })
      alvos = [{ id: b.driveFileId, nome: b.nome || 'documento.docx' }]
    }
    if (!alvos.length) return NextResponse.json({ sucesso: true, convertidos: [], falhas: [] })

    const convertidos = [], falhas = []
    for (const w of alvos) {
      if (resta() < 10000) { falhas.push(`${w.nome}: tempo esgotado`); continue }
      const d = await baixarDoDrive(w.id, Math.min(25000, resta() - 8000))
      if (!d.ok) { falhas.push(`${w.nome}: não consegui baixar do Drive (${d.erro})`); continue }
      const conv = await wordParaPdf(d.bytes, w.nome || d.nome)
      if (!conv.ok) { falhas.push(`${w.nome}: ${conv.erro}`); continue }
      try {
        const up = await chamarGAS({ action: 'uploadAnexoEdital', base64: conv.bytes.toString('base64'),
          mimeType: 'application/pdf', nomeArquivo: conv.nome, empresaNome: empresaNome || 'Geral' }, Math.min(30, Math.floor(resta() / 1000)))
        if (up?.ok) convertidos.push({ nome: conv.nome, url: up.driveFileUrl, id: up.driveFileId, convertidoDe: w.nome,
          ...(w.pncpUrl ? { pncpUrl: w.pncpUrl } : {}) })
        else falhas.push(`${w.nome}: ${up?.erro || 'falha ao gravar no Drive'}`)
      } catch (e) { falhas.push(`${w.nome}: ${e.message}`) }
    }

    if (linha && convertidos.length) {
      // cada cópia em PDF entra logo depois do Word de origem
      const novos = []
      anexos.forEach(a => {
        novos.push(a)
        const c = convertidos.find(x => x.convertidoDe === a.nome && alvos.some(w => w.id === a.id))
        if (c) novos.push(c)
      })
      const up = await atualizarLinha('Licitacoes', 'id', linha.id, { anexosJson: JSON.stringify(novos) })
      if (!up.ok) return NextResponse.json({ sucesso: false, erro: 'Cópias geradas, mas não consegui salvar na licitação: ' + up.erro, convertidos, falhas })
      return NextResponse.json({ sucesso: true, convertidos, anexos: novos, falhas })
    }
    if (!convertidos.length) return NextResponse.json({ sucesso: false, erro: falhas.join(' · ') || 'Nada convertido.', falhas })
    return NextResponse.json({ sucesso: true, convertidos, falhas })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro ao converter: ' + e.message }, { status: 500 })
  }
}
