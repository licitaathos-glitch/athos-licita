// Leitura do acervo técnico no servidor — compartilhada pelas rotas do
// acervo, da importação e da análise de qualificação técnica da licitação.
import { lerAba, garantirAba } from '@/lib/google'
import { empresasComMenu } from '@/lib/auth'
import { juntarChunk } from '@/lib/chunkCampo'
import { COLS_ACERVO, CAMPOS_ACERVO, CHUNKS_SERVICOS, parseServicos } from '@/lib/acervo'

export async function contextoAcervo(usuario, menu = 'acervo') {
  await garantirAba('AcervoTecnico', COLS_ACERVO)
  const todas = await lerAba('Empresas')
  const empresas = empresasComMenu(usuario, menu, todas.filter(e => e.id))
  return { empresas, ids: new Set(empresas.map(e => String(e.id).trim())) }
}

export function linhaParaDoc(a) {
  const doc = {
    id: a.id,
    empresa_id: String(a.empresaId || '').trim(),
    empresa_nome: a.empresaNome || '',
    servicos: parseServicos(juntarChunk(a, 'servicosJson', CHUNKS_SERVICOS)),
    salvoEm: a.salvoEm || '',
    atualizadoEm: a.atualizadoEm || '',
  }
  CAMPOS_ACERVO.forEach(c => { doc[c] = a[c] || '' })
  doc.tipo = doc.tipo || 'atestado'
  doc.natureza = doc.natureza || 'operacional'
  return doc
}

export async function listarAcervo(ids) {
  const [linhas, atas, documentos] = await Promise.all([
    lerAba('AcervoTecnico'),
    lerAba('Atas').catch(() => []),
    lerAba('Documentos').catch(() => []),
  ])
  // Documento importado que chegou sem arquivo (a ata/contrato ou a certidão de
  // origem ainda não tinha o PDF guardado quando a importação rodou) passa a
  // usar o arquivo que a origem tem HOJE — sem precisar importar de novo.
  const atasPorId = new Map(atas.filter(a => a.id).map(a => [String(a.id).trim(), a]))
  const docsPorId = new Map(documentos.filter(d => d.id).map(d => [String(d.id).trim(), d]))
  return linhas
    .filter(a => a.id && ids.has(String(a.empresaId || '').trim()))
    .map(linhaParaDoc)
    .map(doc => {
      if (doc.arquivoUrl || doc.driveFileId || !doc.origemId) return doc
      const chave = String(doc.origemId).trim()
      if (doc.origem === 'atas') {
        const a = atasPorId.get(chave)
        if (a?.arquivoUrl) return { ...doc, arquivoUrl: a.arquivoUrl, arquivoNome: doc.arquivoNome || a.arquivoNome || '', arquivoDaOrigem: true }
      }
      if (doc.origem === 'certidoes') {
        const d = docsPorId.get(chave)
        if (d?.drive_file_url || d?.drive_file_id) return { ...doc, arquivoUrl: d.drive_file_url || '', driveFileId: d.drive_file_id || '', arquivoDaOrigem: true }
      }
      return doc
    })
}


// Análise de qualificação técnica salva de uma licitação + o acervo da empresa
// (para dar nome aos documentos citados). Usado no e-mail de resumo ao cliente.
export async function analiseQualTecnicaDaLicitacao(licitacaoId, empresaId) {
  try {
    const linhas = await lerAba('AnaliseQualTecnica')
    const linha = linhas.find(l => String(l.licitacaoId || '').trim() === String(licitacaoId || '').trim())
    if (!linha) return null
    const analise = JSON.parse(juntarChunk(linha, 'analiseJson', 3) || 'null')
    if (!analise?.exigencias?.length) return null
    const acervo = await listarAcervo(new Set([String(empresaId || '').trim()]))
    return { analise, acervo }
  } catch { return null }
}

