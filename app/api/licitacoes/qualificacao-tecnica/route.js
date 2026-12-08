import { NextResponse } from 'next/server'
import { lerAba, adicionarLinha, atualizarLinha, garantirAba } from '@/lib/google'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu, empresasComMenu } from '@/lib/auth'
import { novoId } from '@/lib/uuid'
import { chunkCampo, juntarChunk, nomesChunk } from '@/lib/chunkCampo'
import { COLS_ACERVO } from '@/lib/acervo'
import { listarAcervo } from '@/lib/acervoServidor'

// Análise "qualificação técnica do edital x acervo da empresa" de uma licitação.
// Fica numa aba própria (AnaliseQualTecnica), uma linha por licitação, para não
// inchar a aba Licitacoes, que já tem dezenas de colunas.
//
// Quem lê o edital e compara é a IA no Apps Script (chamada direto do
// navegador, sem o limite de tempo da Vercel). Esta rota só entrega o acervo
// da empresa da licitação e guarda o resultado — inclusive os ajustes manuais
// de quem conferiu.

const CHUNKS = 3
const COLS = ['id', 'licitacaoId', 'empresaId', ...nomesChunk('analiseJson', CHUNKS), 'analisadoEm', 'atualizadoEm']

async function licitacaoPermitida(usuario, licitacaoId) {
  const todas = await lerAba('Empresas')
  const ids = new Set(empresasComMenu(usuario, 'licitacoes', todas.filter(e => e.id)).map(e => String(e.id).trim()))
  const lic = (await lerAba('Licitacoes')).find(l => String(l.id || '').trim() === String(licitacaoId || '').trim())
  if (!lic) return { erro: 'Licitação não encontrada.', status: 404 }
  const empresaId = String(lic.empresaId || '').trim()
  if (!ids.has(empresaId)) return { erro: 'Sem acesso a esta licitação.', status: 403 }
  return { lic, empresaId }
}

export async function GET(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso a licitações.' }, { status: 403 })
  try {
    const licitacaoId = new URL(req.url).searchParams.get('licitacaoId')
    const p = await licitacaoPermitida(usuario, licitacaoId)
    if (p.erro) return NextResponse.json({ sucesso: false, erro: p.erro }, { status: p.status })

    await Promise.all([garantirAba('AnaliseQualTecnica', COLS), garantirAba('AcervoTecnico', COLS_ACERVO)])
    const [linhas, acervo] = await Promise.all([
      lerAba('AnaliseQualTecnica'),
      // O acervo da empresa dona da licitação — quem pode ver a licitação pode
      // ver contra o que ela está sendo comparada
      listarAcervo(new Set([p.empresaId])),
    ])
    const linha = linhas.find(l => String(l.licitacaoId || '').trim() === String(licitacaoId).trim())
    let analise = null
    if (linha) { try { analise = JSON.parse(juntarChunk(linha, 'analiseJson', CHUNKS) || 'null') } catch { analise = null } }
    return NextResponse.json({ sucesso: true, analise, acervo, empresaId: p.empresaId })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}

export async function POST(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso a licitações.' }, { status: 403 })
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })
  try {
    const b = await req.json()
    const p = await licitacaoPermitida(usuario, b.licitacaoId)
    if (p.erro) return NextResponse.json({ sucesso: false, erro: p.erro }, { status: p.status })
    if (!b.analise || !Array.isArray(b.analise.exigencias)) {
      return NextResponse.json({ sucesso: false, erro: 'Análise inválida.' })
    }

    await garantirAba('AnaliseQualTecnica', COLS)
    let partes
    try { partes = chunkCampo('analiseJson', JSON.stringify(b.analise), CHUNKS) }
    catch (e) { return NextResponse.json({ sucesso: false, erro: 'Análise grande demais para gravar: ' + e.message }) }

    const agora = new Date().toISOString()
    const existente = (await lerAba('AnaliseQualTecnica'))
      .find(l => String(l.licitacaoId || '').trim() === String(b.licitacaoId).trim())
    let r
    if (existente) {
      r = await atualizarLinha('AnaliseQualTecnica', 'id', existente.id, {
        ...partes, atualizadoEm: agora, ...(b.novaLeitura ? { analisadoEm: agora } : {}),
      })
    } else {
      r = await adicionarLinha('AnaliseQualTecnica', {
        id: novoId(), licitacaoId: String(b.licitacaoId).trim(), empresaId: p.empresaId,
        ...partes, analisadoEm: agora, atualizadoEm: agora,
      })
    }
    if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro })

    // Confere se gravou de verdade (mesma lição do resumo da IA: sem conferir,
    // uma recusa da planilha aparecia como "salvo")
    const conferida = (await lerAba('AnaliseQualTecnica'))
      .find(l => String(l.licitacaoId || '').trim() === String(b.licitacaoId).trim())
    if (!conferida || !String(conferida.analiseJson || '').trim()) {
      return NextResponse.json({ sucesso: false, erro: 'A análise não entrou na planilha (aba AnaliseQualTecnica). Tente de novo.' })
    }
    return NextResponse.json({ sucesso: true })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro ao salvar: ' + e.message }, { status: 500 })
  }
}
