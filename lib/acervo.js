// Acervo técnico da empresa — atestados, CATs, contratos e atas usados para
// comprovar qualificação técnica (art. 67 da Lei 14.133).
//
// Cada documento guarda a LISTA DE SERVIÇOS com quantitativos, porque é isso
// que o edital pede ("manutenção predial em área mínima de 5.000 m²") e é isso
// que se compara. Um atestado só com o PDF e uma validade (como ficava em
// Certidões) não permite dizer se atende ou não.

export const TIPOS_ACERVO = [
  { id: 'atestado',  nome: 'Atestado de capacidade técnica', prova: true },
  { id: 'cat',       nome: 'CAT — Certidão de Acervo Técnico', prova: true },
  { id: 'contrato',  nome: 'Contrato', prova: false },
  { id: 'ata',       nome: 'Ata de registro de preços', prova: false },
  { id: 'nf',        nome: 'Nota fiscal / empenho', prova: false },
  { id: 'outro',     nome: 'Outro documento', prova: false },
]

// Natureza da comprovação: a empresa (técnico-operacional, art. 67, II, da
// Lei 14.133) ou o profissional do quadro (técnico-profissional, art. 67, I,
// da Lei 14.133). Editais costumam pedir as duas coisas separadamente.
export const NATUREZAS = [
  { id: 'operacional',  nome: 'Técnico-operacional (empresa)' },
  { id: 'profissional', nome: 'Técnico-profissional (responsável técnico)' },
]

export const nomeTipoAcervo = id => TIPOS_ACERVO.find(t => t.id === id)?.nome || 'Documento'
export const ehProvaFormal = id => !!TIPOS_ACERVO.find(t => t.id === id)?.prova

// Campos gravados na aba AcervoTecnico (além de id/empresa/servicos)
export const CAMPOS_ACERVO = ['tipo', 'natureza', 'titulo', 'numero', 'contratante', 'cnpjContratante', 'uf',
  'objeto', 'dataInicio', 'dataFim', 'dataEmissao', 'valor', 'responsavelTecnico', 'registroConselho',
  'numeroCAT', 'arquivoUrl', 'arquivoNome', 'driveFileId', 'observacoes', 'origem', 'origemId']

// Serviços podem ser muitos (uma ata com 300 itens), por isso vão em até 3 colunas
export const CHUNKS_SERVICOS = 3

export const COLS_ACERVO = ['id', 'empresaId', 'empresaNome', ...CAMPOS_ACERVO,
  'servicosJson', 'servicosJson_2', 'servicosJson_3', 'salvoEm', 'atualizadoEm']

export function parseServicos(json) {
  try {
    const a = JSON.parse(json || '[]')
    return Array.isArray(a) ? a.filter(s => s && String(s.descricao || '').trim()) : []
  } catch { return [] }
}

// Texto curto do período, para listas e para a IA
export function periodoTexto(d) {
  const ini = d.dataInicio || ''
  const fim = d.dataFim || ''
  if (ini && fim) return `${ini} a ${fim}`
  if (ini) return `desde ${ini}`
  if (fim) return `até ${fim}`
  return d.dataEmissao ? `emitido em ${d.dataEmissao}` : ''
}

// Versão enxuta do acervo enviada à IA junto com o edital. Descrições longas e
// atas com centenas de itens são cortadas para o pedido não ficar enorme —
// o que interessa para comparar é o serviço e o quantitativo.
export function acervoParaIA(docs, { maxServicos = 120, maxDescricao = 220 } = {}) {
  return (docs || []).map(d => ({
    id: d.id,
    tipo: nomeTipoAcervo(d.tipo),
    provaFormal: ehProvaFormal(d.tipo),
    natureza: d.natureza || 'operacional',
    titulo: d.titulo || '',
    contratante: d.contratante || '',
    objeto: String(d.objeto || '').slice(0, 400),
    periodo: periodoTexto(d),
    responsavelTecnico: d.responsavelTecnico || '',
    registroConselho: d.registroConselho || '',
    numeroCAT: d.numeroCAT || '',
    servicos: (d.servicos || []).slice(0, maxServicos).map(s => ({
      descricao: String(s.descricao || '').slice(0, maxDescricao),
      quantidade: s.quantidade === '' || s.quantidade === undefined ? null : Number(s.quantidade),
      unidade: s.unidade || '',
    })),
  }))
}

// ── Análise "qualificação técnica x acervo" ─────────────────────────────────

export const STATUS_EXIGENCIA = {
  atende:        { nome: 'Atende',              cor: '#16A34A', fundo: '#DCFCE7', ico: '✅' },
  parcial:       { nome: 'Atende parcialmente', cor: '#D97706', fundo: '#FEF3C7', ico: '⚠️' },
  nao_atende:    { nome: 'Não atende',          cor: '#DC2626', fundo: '#FEE2E2', ico: '❌' },
  verificar:     { nome: 'Verificar',           cor: '#2563EB', fundo: '#DBEAFE', ico: '🔎' },
  nao_se_aplica: { nome: 'Não se aplica',       cor: '#64748B', fundo: '#F1F5F9', ico: '➖' },
}

export const CATEGORIAS_EXIGENCIA = {
  operacional:  'Atestado técnico-operacional (empresa)',
  profissional: 'Técnico-profissional (responsável técnico / CAT)',
  registro:     'Registro em conselho / entidade',
  equipe:       'Equipe técnica / quadro permanente',
  vistoria:     'Vistoria técnica',
  documento:    'Documento técnico (licença, certificação, alvará)',
  declaracao:   'Declaração técnica',
  outro:        'Outra exigência',
}

// Status que vale: o ajuste manual (quem conferiu) prevalece sobre o da IA
export function statusFinal(ex) {
  return ex?.ajuste?.status || ex?.avaliacao?.status || 'verificar'
}

// Veredito geral: basta uma exigência não atendida para a habilitação técnica
// cair; "parcial" e "verificar" pedem atenção antes de decidir participar.
export function veredito(analise) {
  const lista = (analise?.exigencias || []).filter(e => statusFinal(e) !== 'nao_se_aplica')
  if (!lista.length) return null
  const cont = { atende: 0, parcial: 0, nao_atende: 0, verificar: 0 }
  lista.forEach(e => { const s = statusFinal(e); if (cont[s] !== undefined) cont[s]++ })
  let geral = 'atende'
  if (cont.nao_atende) geral = 'nao_atende'
  else if (cont.parcial) geral = 'parcial'
  else if (cont.verificar) geral = 'verificar'
  return { geral, ...cont, total: lista.length }
}

const fmtNum = n => (n === null || n === undefined || n === '' || isNaN(Number(n)))
  ? '' : Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 })

export function textoQuantitativo(ex) {
  const q = fmtNum(ex.quantidadeMinima)
  if (!q) return ''
  return `mínimo ${q}${ex.unidade ? ' ' + ex.unidade : ''}${ex.percentual ? ` (${ex.percentual})` : ''}`
}

// Texto que substitui o "Qualificação técnica" genérico do resumo (PDF,
// e-mail, cotação): uma linha por exigência, com a referência no edital e o
// resultado da comparação com o acervo.
//
// comResultado: false gera só o que o edital exige, sem dizer o que a empresa
// tem ou não tem — é a versão que vai para o resumo geral, que também segue no
// pedido de cotação para fornecedores. O resultado da comparação é interno e
// só aparece para quem é da casa (tela, Resumo em PDF e e-mail ao cliente).
export function resumoQualTecnicaTexto(analise, nomeDoc, { comResultado = true } = {}) {
  const lista = analise?.exigencias || []
  if (!lista.length) return ''
  if (!comResultado) {
    return lista.map(ex => {
      const quant = textoQuantitativo(ex)
      return [`• ${ex.descricao}`, quant ? ` — ${quant}` : '',
        ex.permiteSomatorio === 'sim' ? ' (admite somatório de atestados)' : ex.permiteSomatorio === 'nao' ? ' (sem somatório)' : '',
        ex.periodoMinimo ? ` — período mínimo: ${ex.periodoMinimo}` : '',
        ex.referencia ? ` [${ex.referencia}]` : ''].join('')
    }).join('\n')
  }
  const v = veredito(analise)
  const cab = v
    ? `${v.total} exigência(s) técnica(s); comparado com o acervo da empresa: ${[
        v.atende && `${v.atende} atende`, v.parcial && `${v.parcial} parcial`,
        v.nao_atende && `${v.nao_atende} não atende`, v.verificar && `${v.verificar} a verificar`,
      ].filter(Boolean).join(', ')}.`
    : ''
  return [cab, ...lista.map(ex => {
    const st = STATUS_EXIGENCIA[statusFinal(ex)] || STATUS_EXIGENCIA.verificar
    const quant = textoQuantitativo(ex)
    const docs = (ex.avaliacao?.documentos || [])
      .map(d => nomeDoc ? nomeDoc(d.id) : '').filter(Boolean)
    const partes = [
      `• ${ex.descricao}`,
      quant ? ` — ${quant}` : '',
      ex.referencia ? ` [${ex.referencia}]` : '',
      ` → ${st.ico} ${st.nome}`,
      docs.length ? ` (${docs.join('; ')})` : '',
      ex.avaliacao?.falta && statusFinal(ex) !== 'atende' ? ` — falta: ${ex.avaliacao.falta}` : '',
    ]
    return partes.join('')
  })].filter(Boolean).join('\n')
}

// Nome curto de um documento do acervo, para citar no resumo
export function nomeDocAcervo(acervo) {
  const mapa = Object.fromEntries((acervo || []).map(d => [d.id, d]))
  return id => {
    const d = mapa[id]
    if (!d) return ''
    return d.titulo || [d.contratante, d.numero].filter(Boolean).join(' ') || 'documento do acervo'
  }
}
