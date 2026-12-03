import { NextResponse } from 'next/server'
import { lerAba } from '@/lib/google'
import { getUsuarioFromReq, podeAcessarMenu, empresasComMenu } from '@/lib/auth'
import { lerContextos } from '@/lib/cruzamentoServidor'

// GET ?empresaId=... — o que a tela precisa para cruzar a busca manual no
// navegador: histórico de itens da empresa e índice do que já está na plataforma.
export async function GET(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'oportunidades')) return NextResponse.json({ sucesso: false, erro: 'Seu usuário não tem acesso a este módulo.' }, { status: 403 })

  try {
    const empresaId = String(new URL(req.url).searchParams.get('empresaId') || '').trim()
    if (!empresaId) return NextResponse.json({ sucesso: false, erro: 'Informe a empresa.' })
    const todas = await lerAba('Empresas')
    const ids = new Set(empresasComMenu(usuario, 'oportunidades', todas.filter(e => e.id)).map(e => String(e.id).trim()))
    if (!ids.has(empresaId)) return NextResponse.json({ sucesso: false, erro: 'Empresa fora do seu acesso.' }, { status: 403 })

    const [ctx] = await lerContextos([empresaId])
    if (!ctx) return NextResponse.json({ sucesso: true, historico: [], indice: { porPNCP: {}, porUasg: {}, porOrgao: {} } })
    return NextResponse.json({ sucesso: true, historico: ctx.historico, indice: ctx.indice })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}
