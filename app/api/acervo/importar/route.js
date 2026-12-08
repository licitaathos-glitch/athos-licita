import { NextResponse } from 'next/server'
import { lerAba, adicionarLinhas } from '@/lib/google'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu } from '@/lib/auth'
import { novoId } from '@/lib/uuid'
import { chunkCampo } from '@/lib/chunkCampo'
import { CHUNKS_SERVICOS } from '@/lib/acervo'
import { contextoAcervo } from '@/lib/acervoServidor'

// Leva para o acervo técnico o que já está cadastrado em outros módulos,
// empresa por empresa:
//  • contratos (e, se pedido, atas) de "Atas e Contratos" — com os itens e
//    quantidades que o preenchimento automático já extraiu dos PDFs;
//  • atestados que estavam em Certidões (tipo "Atestado de Capacidade Técnica").
// Nada é apagado nem alterado na origem. Cada registro importado guarda de onde
// veio (origem + origemId), então rodar de novo não duplica.

export const maxDuration = 60

function itensDaAta(json) {
  try {
    const a = JSON.parse(json || '[]')
    return (Array.isArray(a) ? a : [])
      .filter(it => String(it?.descricao || '').trim())
      .map(it => ({
        descricao: String(it.descricao).trim() + (it.marca ? ` (marca ${it.marca})` : ''),
        quantidade: it.quantidade === '' || it.quantidade === undefined ? '' : Number(it.quantidade) || 0,
        unidade: String(it.unidade || '').trim(),
      }))
  } catch { return [] }
}

function somaValor(json) {
  try {
    const a = JSON.parse(json || '[]')
    const t = (Array.isArray(a) ? a : []).reduce((s, it) => s + (Number(it.quantidade) || 0) * (Number(it.valorUnitario) || 0), 0)
    return t ? t.toFixed(2) : ''
  } catch { return '' }
}

export async function POST(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'acervo')) return NextResponse.json({ sucesso: false, erro: 'Seu usuário não tem acesso a este módulo.' }, { status: 403 })
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

  try {
    const b = await req.json().catch(() => ({}))
    const simular = !!b.simular
    const incluirAtas = !!b.incluirAtas
    const { empresas, ids } = await contextoAcervo(usuario)

    // Uma empresa (a selecionada na barra lateral) ou todas as que o usuário alcança
    let alvo = ids
    if (b.empresaId) {
      const id = String(b.empresaId).trim()
      if (!ids.has(id)) return NextResponse.json({ sucesso: false, erro: 'Sem acesso a esta empresa.' }, { status: 403 })
      alvo = new Set([id])
    }
    const nomePorId = Object.fromEntries(empresas.map(e => [String(e.id).trim(), e.nome]))

    const [acervo, atas, documentos] = await Promise.all([
      lerAba('AcervoTecnico'), lerAba('Atas').catch(() => []), lerAba('Documentos').catch(() => []),
    ])
    const jaImportado = new Set(acervo
      .filter(a => a.origem && a.origemId)
      .map(a => `${a.origem}|${String(a.origemId).trim()}`))

    const novos = []
    const resumo = {}
    const conta = (empresaId, chave) => {
      if (!resumo[empresaId]) resumo[empresaId] = { empresa: nomePorId[empresaId] || empresaId, contratos: 0, atas: 0, atestados: 0, jaExistiam: 0 }
      resumo[empresaId][chave]++
    }
    const agora = new Date().toISOString()

    for (const a of atas) {
      const empresaId = String(a.empresaId || '').trim()
      if (!a.id || !alvo.has(empresaId)) continue
      const ehContrato = String(a.tipoDocumento || 'Ata').trim() === 'Contrato'
      if (!ehContrato && !incluirAtas) continue
      if (jaImportado.has(`atas|${String(a.id).trim()}`)) { conta(empresaId, 'jaExistiam'); continue }
      conta(empresaId, ehContrato ? 'contratos' : 'atas')
      const servicos = itensDaAta(a.itensJson)
      novos.push({
        id: novoId(), empresaId, empresaNome: nomePorId[empresaId] || a.empresaNome || '',
        tipo: ehContrato ? 'contrato' : 'ata',
        natureza: 'operacional',
        titulo: `${ehContrato ? 'Contrato' : 'Ata'} ${a.numeroAta || ''}`.trim(),
        numero: a.numeroAta || '',
        contratante: a.orgao || '',
        cnpjContratante: a.cnpjOrgao || '',
        uf: a.uf || '',
        objeto: a.objeto || '',
        dataInicio: a.dataAssinatura || '',
        dataFim: a.vencimento || '',
        valor: somaValor(a.itensJson),
        arquivoUrl: a.arquivoUrl || '',
        arquivoNome: a.arquivoNome || '',
        observacoes: 'Importado de Atas e Contratos — quantidades contratadas/registradas, não necessariamente executadas.'
          + (a.licitacao ? ` Origem: ${a.licitacao}.` : ''),
        origem: 'atas', origemId: String(a.id).trim(),
        ...chunkCampo('servicosJson', JSON.stringify(servicos), CHUNKS_SERVICOS),
        salvoEm: agora,
      })
    }

    for (const d of documentos) {
      const empresaId = String(d.empresa_id || '').trim()
      if (!d.id || !alvo.has(empresaId)) continue
      if (String(d.tipo_slug || '').trim() !== 'atst') continue
      if (jaImportado.has(`certidoes|${String(d.id).trim()}`)) { conta(empresaId, 'jaExistiam'); continue }
      conta(empresaId, 'atestados')
      novos.push({
        id: novoId(), empresaId, empresaNome: nomePorId[empresaId] || '',
        tipo: 'atestado',
        natureza: 'operacional',
        titulo: d.titulo || d.observacao || 'Atestado de capacidade técnica',
        observacoes: 'Importado de Certidões. Abra o documento e use "🤖 Ler com IA" para preencher contratante, período e serviços com quantitativos.'
          + (d.observacao ? ` Observação original: ${d.observacao}` : ''),
        arquivoUrl: d.drive_file_url || '',
        driveFileId: d.drive_file_id || '',
        arquivoNome: '',
        origem: 'certidoes', origemId: String(d.id).trim(),
        ...chunkCampo('servicosJson', '[]', CHUNKS_SERVICOS),
        salvoEm: agora,
      })
    }

    const lista = Object.values(resumo)
    if (simular) return NextResponse.json({ sucesso: true, simulacao: true, novos: novos.length, resumo: lista })

    if (novos.length) {
      const r = await adicionarLinhas('AcervoTecnico', novos)
      if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro })
    }
    return NextResponse.json({ sucesso: true, importados: novos.length, resumo: lista })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro na importação: ' + e.message }, { status: 500 })
  }
}
