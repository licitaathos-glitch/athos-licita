import { NextResponse } from 'next/server'
import { lerAba, atualizarLinha } from '@/lib/google'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu, empresasComMenu } from '@/lib/auth'
import { tipoCompactado, ehNomeCompactado } from '@/lib/descompactar'
import { baixarDoDrive } from '@/lib/driveArquivo'
import { abrirEGravar } from '@/lib/abrirCompactado'

export const maxDuration = 60
export const runtime = 'nodejs'

// Abre um anexo .rar/.zip que já está no Drive e anexa os arquivos de dentro.
//
// Corpo: { driveFileId, nome, empresaNome, licitacaoId?, ignorarNomes? }
//  - ignorarNomes: nomes de arquivos que a licitação já tem — esses não são
//    gravados de novo (re-extração do mesmo .zip devolve só o que é novo)
//  - com licitacaoId: troca, na própria licitação (aba Licitacoes), o anexo
//    compactado pelos arquivos extraídos — é o que a IA lê em seguida;
//    sem driveFileId, abre todos os compactados anexados a ela.
//  - sem licitacaoId (tela de Incluir, licitação ainda não salva): só grava
//    os arquivos no Drive e devolve a lista para a tela.
// Resposta: { sucesso, arquivos: [{ nome, url, id }], trocados, ignorados, falhas }
export async function POST(req) {
  const inicio = Date.now()
  const restante = () => 55000 - (Date.now() - inicio)
  try {
    const usuario = await getUsuarioFromReq(req)
    if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
    if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso ao módulo.' }, { status: 403 })
    if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

    const b = await req.json()
    let empresaNome = b.empresaNome || ''
    let linha = null, anexos = []
    let alvos = []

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
      if (!anexos.length && linha.anexoDriveId) anexos = [{ nome: '', url: linha.anexoDriveUrl, id: linha.anexoDriveId }]
      alvos = b.driveFileId
        ? anexos.filter(a => String(a.id || '') === String(b.driveFileId))
        : anexos.filter(a => a.id && ehNomeCompactado(a.nome))
      if (!alvos.length && b.driveFileId) alvos = [{ id: b.driveFileId, nome: b.nome || '' }]
    } else {
      if (!b.driveFileId) return NextResponse.json({ sucesso: false, erro: 'Arquivo não informado.' })
      alvos = [{ id: b.driveFileId, nome: b.nome || '' }]
    }
    if (!alvos.length) return NextResponse.json({ sucesso: true, arquivos: [], trocados: 0, ignorados: [], falhas: [] })

    const extraidosPorAlvo = new Map()
    const ignorados = [], falhas = [], jaExistiam = []

    for (const alvo of alvos) {
      if (restante() < 15000) { falhas.push(`${alvo.nome || 'compactado'}: tempo esgotado antes de abrir`); continue }
      // 1) baixa o compactado do Drive (em partes, se passar de 8 MB)
      const d = await baixarDoDrive(alvo.id, Math.min(35000, restante() - 12000))
      if (!d.ok) { falhas.push(`${alvo.nome || 'compactado'}: não consegui baixar do Drive (${d.erro})`); continue }
      const nomeAlvo = alvo.nome || d.nome || ''
      if (!tipoCompactado(d.bytes, nomeAlvo)) { falhas.push(`${nomeAlvo}: não é um .rar/.zip válido`); continue }

      // 2) abre e grava cada arquivo de dentro (o que já existe não sobe de novo)
      const res = await abrirEGravar({ bytes: d.bytes, nome: nomeAlvo, empresaNome, ignorarNomes: b.ignorarNomes, prazoMs: restante() - 2000 })
      ignorados.push(...(res.ignorados || []))
      jaExistiam.push(...(res.jaExistiam || []))
      falhas.push(...(res.falhas || []))
      if (res.erro) { falhas.push(`${nomeAlvo}: ${res.erro}`); continue }
      // Tudo de dentro já estava anexado: o compactado sai da lista mesmo assim
      if (res.arquivos.length || res.jaExistiam?.length) extraidosPorAlvo.set(String(alvo.id), res.arquivos)
    }

    const arquivos = [...extraidosPorAlvo.values()].flat()

    // 4) na licitação salva: o compactado sai, os arquivos de dentro entram no lugar
    let trocados = 0
    if (linha && extraidosPorAlvo.size) {
      const novos = []
      anexos.forEach(a => {
        const ext = extraidosPorAlvo.get(String(a.id || ''))
        if (ext) { novos.push(...ext); trocados++ } else novos.push(a)
      })
      if (!trocados) novos.push(...arquivos)   // compactado só no campo antigo
      const campos = { anexosJson: JSON.stringify(novos) }
      const principal = String(linha.anexoDriveId || '')
      if (!principal || extraidosPorAlvo.has(principal)) {
        const pdf = novos.find(x => /\.pdf$/i.test(x.nome || '')) || novos[0]
        campos.anexoDriveId = pdf?.id || ''
        campos.anexoDriveUrl = pdf?.url || ''
      }
      const up = await atualizarLinha('Licitacoes', 'id', linha.id, campos)
      if (!up.ok) return NextResponse.json({ sucesso: false, erro: 'Arquivos extraídos, mas não consegui salvar na licitação: ' + up.erro, arquivos })
      return NextResponse.json({ sucesso: true, arquivos, anexos: novos, anexoDriveId: campos.anexoDriveId ?? principal, anexoDriveUrl: campos.anexoDriveUrl ?? linha.anexoDriveUrl, trocados, ignorados, falhas })
    }

    if (!arquivos.length && jaExistiam.length && !falhas.length) return NextResponse.json({ sucesso: true, arquivos: [], jaExistiam, trocados, ignorados, falhas })
    if (!arquivos.length) return NextResponse.json({ sucesso: false, erro: falhas.join(' · ') || 'Nada para extrair.', falhas, jaExistiam })
    return NextResponse.json({ sucesso: true, arquivos, jaExistiam, trocados, ignorados, falhas })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro ao descompactar: ' + e.message }, { status: 500 })
  }
}
