import { NextResponse } from 'next/server'
import { lerAba, adicionarLinha, atualizarLinha, excluirLinha } from '@/lib/google'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu } from '@/lib/auth'
import { novoId } from '@/lib/uuid'
import { chunkCampo } from '@/lib/chunkCampo'
import { CAMPOS_ACERVO, CHUNKS_SERVICOS } from '@/lib/acervo'
import { contextoAcervo, listarAcervo } from '@/lib/acervoServidor'

// Acervo técnico por empresa (aba AcervoTecnico). Cada linha é um atestado,
// CAT, contrato ou ata com a lista de serviços e quantitativos.

const naoAutenticado = () => NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
const semMenu = () => NextResponse.json({ sucesso: false, erro: 'Seu usuário não tem acesso a este módulo.' }, { status: 403 })

export async function GET(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return naoAutenticado()
  if (!podeAcessarMenu(usuario, 'acervo')) return semMenu()
  try {
    const { ids } = await contextoAcervo(usuario)
    const docs = (await listarAcervo(ids))
      .sort((a, b) => String(a.contratante).localeCompare(String(b.contratante), 'pt-BR'))
    return NextResponse.json({ sucesso: true, acervo: docs })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}

export async function POST(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return naoAutenticado()
  if (!podeAcessarMenu(usuario, 'acervo')) return semMenu()
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

  try {
    const b = await req.json()
    const { empresas, ids } = await contextoAcervo(usuario)
    const empresaId = String(b.empresa_id || '').trim()
    if (!ids.has(empresaId)) return NextResponse.json({ sucesso: false, erro: 'Sem acesso a esta empresa.' }, { status: 403 })
    if (!String(b.contratante || b.titulo || b.objeto || '').trim()) {
      return NextResponse.json({ sucesso: false, erro: 'Informe ao menos o contratante (quem emitiu) ou o objeto.' })
    }

    const campos = {}
    CAMPOS_ACERVO.forEach(c => { if (b[c] !== undefined) campos[c] = String(b[c] ?? '') })
    const servicos = (Array.isArray(b.servicos) ? b.servicos : [])
      .filter(s => String(s?.descricao || '').trim())
      .map(s => ({
        descricao: String(s.descricao).trim(),
        quantidade: s.quantidade === '' || s.quantidade === null || s.quantidade === undefined ? '' : Number(String(s.quantidade).replace(',', '.')) || 0,
        unidade: String(s.unidade || '').trim(),
      }))
    try { Object.assign(campos, chunkCampo('servicosJson', JSON.stringify(servicos), CHUNKS_SERVICOS)) }
    catch (e) { return NextResponse.json({ sucesso: false, erro: 'Lista de serviços grande demais: ' + e.message }) }

    if (b.id) {
      const atual = (await lerAba('AcervoTecnico')).find(a => String(a.id || '').trim() === String(b.id).trim())
      if (!atual) return NextResponse.json({ sucesso: false, erro: 'Documento não encontrado.' })
      if (!ids.has(String(atual.empresaId || '').trim())) return NextResponse.json({ sucesso: false, erro: 'Sem permissão.' }, { status: 403 })
      const r = await atualizarLinha('AcervoTecnico', 'id', b.id, { ...campos, atualizadoEm: new Date().toISOString() })
      if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro })
      return NextResponse.json({ sucesso: true, id: b.id })
    }

    const empresa = empresas.find(e => String(e.id).trim() === empresaId)
    const id = novoId()
    const r = await adicionarLinha('AcervoTecnico', {
      id, empresaId, empresaNome: empresa?.nome || '',
      ...campos,
      origem: campos.origem || 'manual',
      salvoEm: new Date().toISOString(),
    })
    if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro })

    // Mesma conferência das atas: a linha precisa ter entrado com a empresa certa
    const gravada = (await lerAba('AcervoTecnico')).find(a => String(a.id || '').trim() === id)
    if (!gravada || String(gravada.empresaId || '').trim() !== empresaId) {
      return NextResponse.json({ sucesso: false, erro: 'O documento não foi gravado corretamente na planilha (aba AcervoTecnico). Tente de novo.' })
    }
    return NextResponse.json({ sucesso: true, id })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro ao salvar: ' + e.message }, { status: 500 })
  }
}

export async function DELETE(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return naoAutenticado()
  if (!podeAcessarMenu(usuario, 'acervo')) return semMenu()
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })
  try {
    const { id } = await req.json()
    if (!id) return NextResponse.json({ sucesso: false, erro: 'ID obrigatório.' })
    const { ids } = await contextoAcervo(usuario)
    const doc = (await lerAba('AcervoTecnico')).find(a => String(a.id || '').trim() === String(id).trim())
    if (!doc) return NextResponse.json({ sucesso: false, erro: 'Documento não encontrado.' })
    if (!ids.has(String(doc.empresaId || '').trim())) return NextResponse.json({ sucesso: false, erro: 'Sem permissão.' }, { status: 403 })
    const r = await excluirLinha('AcervoTecnico', 'id', id)
    if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro })
    return NextResponse.json({ sucesso: true })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro ao excluir: ' + e.message }, { status: 500 })
  }
}
