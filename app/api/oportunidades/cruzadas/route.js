import { NextResponse } from 'next/server'
import { lerAba, garantirAba } from '@/lib/google'
import { getUsuarioFromReq, podeAcessarMenu, podeEditar, empresasComMenu } from '@/lib/auth'
import {
  ABA_CRUZ, COLS_CRUZ, executarCruzamento, linhaParaOportunidade, ultimaExecucao, isoDeBR, hojeBRT,
} from '@/lib/cruzamentoServidor'

export const maxDuration = 300

async function idsVisiveis(usuario) {
  const todas = await lerAba('Empresas')
  return new Set(empresasComMenu(usuario, 'oportunidades', todas.filter(e => e.id)).map(e => String(e.id).trim()))
}

// GET ?empresaId=...&encerradas=1 — oportunidades já cruzadas (cron ou botão)
export async function GET(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'oportunidades')) return NextResponse.json({ sucesso: false, erro: 'Seu usuário não tem acesso a este módulo.' }, { status: 403 })

  try {
    const { searchParams } = new URL(req.url)
    const empresaId = String(searchParams.get('empresaId') || '').trim()
    const encerradas = searchParams.get('encerradas') === '1'
    const ids = await idsVisiveis(usuario)
    if (empresaId && !ids.has(empresaId)) return NextResponse.json({ sucesso: false, erro: 'Empresa fora do seu acesso.' }, { status: 403 })

    await garantirAba(ABA_CRUZ, COLS_CRUZ)
    const hoje = hojeBRT()
    const linhas = (await lerAba(ABA_CRUZ)).filter(r => {
      const id = String(r.empresaId || '').trim()
      if (empresaId ? id !== empresaId : !ids.has(id)) return false
      if (encerradas) return true
      const lim = isoDeBR(r.dataLimite)
      return !lim || lim >= hoje
    })
    const oportunidades = linhas.map(linhaParaOportunidade)
      .sort((a, b) => b.pontos - a.pontos || String(b.encontradaEm).localeCompare(String(a.encontradaEm)))
      .slice(0, 400)
    return NextResponse.json({ sucesso: true, oportunidades, ultimaExecucao: await ultimaExecucao() })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}

// POST { empresaId, dias } — "Cruzar agora" para uma empresa
export async function POST(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'oportunidades')) return NextResponse.json({ sucesso: false, erro: 'Seu usuário não tem acesso a este módulo.' }, { status: 403 })
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

  try {
    const b = await req.json().catch(() => ({}))
    const empresaId = String(b.empresaId || '').trim()
    if (!empresaId) return NextResponse.json({ sucesso: false, erro: 'Selecione uma empresa.' })
    const ids = await idsVisiveis(usuario)
    if (!ids.has(empresaId)) return NextResponse.json({ sucesso: false, erro: 'Empresa fora do seu acesso.' }, { status: 403 })
    const dias = Math.min(Math.max(parseInt(b.dias) || 1, 1), 7)
    const r = await executarCruzamento({ empresaIds: [empresaId], dias, prazoMs: 240000, maxItens: 200, origem: 'manual' })
    return NextResponse.json({ sucesso: true, ...r })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro no cruzamento: ' + e.message }, { status: 500 })
  }
}
