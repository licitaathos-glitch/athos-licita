import { NextResponse } from 'next/server'
import { chamarGAS } from '@/lib/gas'
import { lerAba, atualizarLinha } from '@/lib/google'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu, empresasComMenu } from '@/lib/auth'
import { descompactar, tipoCompactado, ehNomeCompactado } from '@/lib/descompactar'
import { chaveNome } from '@/lib/chaveNome'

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
    const ignorarChaves = new Set((Array.isArray(b.ignorarNomes) ? b.ignorarNomes : []).map(chaveNome).filter(Boolean))

    for (const alvo of alvos) {
      if (restante() < 15000) { falhas.push(`${alvo.nome || 'compactado'}: tempo esgotado antes de abrir`); continue }
      // 1) baixa o compactado do Drive (quem lê o Drive é o Apps Script)
      const r = await chamarGAS({ action: 'baixarArquivoDrive', driveFileId: alvo.id }, Math.min(30, Math.floor(restante() / 1000) - 10))
      if (!r?.ok || !r.base64) { falhas.push(`${alvo.nome || 'compactado'}: não consegui baixar do Drive (${r?.erro || 'sem resposta'})`); continue }
      const bytes = Buffer.from(r.base64, 'base64')
      if (!tipoCompactado(bytes, alvo.nome || r.nomeArquivo || '')) { falhas.push(`${alvo.nome || r.nomeArquivo}: não é um .rar/.zip válido`); continue }

      // 2) abre
      let conteudo
      try { conteudo = await descompactar(bytes, alvo.nome || r.nomeArquivo) }
      catch (e) { falhas.push(`${alvo.nome || r.nomeArquivo}: ${e.message}`); continue }
      ignorados.push(...conteudo.ignorados)
      if (!conteudo.arquivos.length) { falhas.push(`${alvo.nome || r.nomeArquivo}: está vazio`); continue }
      // Extraindo de novo o mesmo edital: o que a licitação já tem não sobe outra vez
      if (ignorarChaves.size) {
        conteudo.arquivos = conteudo.arquivos.filter(a => {
          if (!ignorarChaves.has(chaveNome(a.nome))) return true
          jaExistiam.push(a.nome); return false
        })
        if (!conteudo.arquivos.length) continue
      }

      // 3) grava cada arquivo no Drive, 4 de cada vez
      const gravados = new Array(conteudo.arquivos.length).fill(null)
      let proximo = 0
      async function trabalhador() {
        while (proximo < conteudo.arquivos.length) {
          const i = proximo++
          const a = conteudo.arquivos[i]
          const segundos = Math.floor(restante() / 1000) - 2
          if (segundos < 5) { falhas.push(`${a.nome}: tempo esgotado`); continue }
          try {
            const up = await chamarGAS({
              action: 'uploadAnexoEdital',
              base64: a.bytes.toString('base64'), mimeType: a.mimeType,
              nomeArquivo: a.nome, empresaNome: empresaNome || 'Geral',
            }, Math.min(40, segundos))
            if (up?.ok) gravados[i] = { nome: a.nome, url: up.driveFileUrl, id: up.driveFileId }
            else falhas.push(`${a.nome}: ${up?.erro || 'falha ao gravar no Drive'}`)
          } catch (e) { falhas.push(`${a.nome}: ${e.message}`) }
        }
      }
      await Promise.all([trabalhador(), trabalhador(), trabalhador(), trabalhador()])
      const ok = gravados.filter(Boolean)
      if (ok.length) extraidosPorAlvo.set(String(alvo.id), ok)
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
