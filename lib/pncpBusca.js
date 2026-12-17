// Acha no PNCP a mesma licitação publicada em outro portal (BLL, Licitanet,
// BNC, Portal de Compras Públicas...). Pela Lei 14.133/2021 (art. 54) o
// edital tem de ser divulgado no PNCP, e de lá vêm os itens e os arquivos.
//
// Usa a busca pública do PNCP (a mesma da tela pncp.gov.br/app/editais) pelo
// nº do edital + nome do órgão, e confere: mesmo número e ano, órgão parecido
// e, quando houver, mesma UF.
import { chamarGAS } from '@/lib/gas'

const sem = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const PALAVRAS_VAZIAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'municipio', 'prefeitura', 'municipal', 'estado', 'governo', 'secretaria', 'fundo', 'camara'])
const palavras = t => sem(t).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(p => p.length > 2 && !PALAVRAS_VAZIAS.has(p))

// "053/2026", "53/2026", "PE 053-2026" → { n: 53, ano: '2026' }
function numeroAno(t) {
  const m = String(t || '').match(/(\d{1,6})\s*[\/\-.]\s*(\d{4})/)
  return m ? { n: parseInt(m[1], 10), ano: m[2] } : null
}

async function buscarJson(url) {
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 9000)
    const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; AthosLicita/1.0)' }, signal: ctl.signal, cache: 'no-store' })
      .finally(() => clearTimeout(t))
    if (r.ok) return await r.json()
  } catch { /* cai para o Apps Script */ }
  // O PNCP às vezes recusa a Vercel ("301 sem Location"); pela rede da Google funciona
  const g = await chamarGAS({ action: 'buscarJsonPNCP', url }, 25).catch(() => null)
  return g?.ok ? g.dados : null
}

// Devolve { achou, numeroPNCP, link, uf, orgao, situacao, candidatos, erro }
export async function acharNoPncp({ numeroEdital, orgao, uf }) {
  const na = numeroAno(numeroEdital)
  if (!na) return { achou: false, erro: 'sem nº do edital no formato 053/2026' }
  const chaveOrgao = palavras(orgao)
  const numeroTexto = `${String(na.n).padStart(3, '0')}/${na.ano}`
  const consultas = [
    `${numeroTexto} ${chaveOrgao.slice(0, 4).join(' ')}`,
    `${na.n}/${na.ano} ${chaveOrgao.slice(0, 4).join(' ')}`,
  ]
  const vistos = new Map()
  for (const q of consultas) {
    const url = `https://pncp.gov.br/api/search/?q=${encodeURIComponent(q.trim())}&tipos_documento=edital&ordenacao=-data&pagina=1&tam_pagina=30`
    const j = await buscarJson(url)
    for (const x of (j?.items || [])) if (x.numero_controle_pncp) vistos.set(x.numero_controle_pncp, x)
    if (vistos.size) break
  }
  if (!vistos.size) return { achou: false, erro: 'a busca do PNCP não devolveu nada para ' + numeroTexto }

  // Pontua: número+ano iguais é obrigatório; órgão e UF desempatam
  const pontos = [...vistos.values()].map(x => {
    const nx = parseInt(x.numero, 10) || (numeroAno(x.title) || {}).n
    const ax = String(x.ano || (numeroAno(x.title) || {}).ano || '')
    if (nx !== na.n || ax !== na.ano) return null
    const px = new Set(palavras(`${x.orgao_nome} ${x.unidade_nome} ${x.municipio_nome}`))
    const comuns = chaveOrgao.filter(p => px.has(p)).length
    let p = chaveOrgao.length ? comuns / chaveOrgao.length : 0.5
    if (uf && x.uf && String(uf).toUpperCase() === String(x.uf).toUpperCase()) p += 0.3
    if (uf && x.uf && String(uf).toUpperCase() !== String(x.uf).toUpperCase()) p -= 0.5
    return { x, p }
  }).filter(Boolean).sort((a, b) => b.p - a.p)

  if (!pontos.length || pontos[0].p < 0.5) {
    return { achou: false, erro: `achei editais ${numeroTexto} no PNCP, mas de outro órgão`, candidatos: pontos.slice(0, 3).map(c => `${c.x.orgao_nome} (${c.x.uf})`) }
  }
  const x = pontos[0].x
  const m = String(x.item_url || '').match(/compras\/(\d{14})\/(\d{4})\/(\d+)/)
  return {
    achou: true,
    numeroPNCP: x.numero_controle_pncp,
    link: m ? `https://pncp.gov.br/app/editais/${m[1]}/${m[2]}/${m[3]}` : '',
    uf: x.uf || '',
    orgao: x.orgao_nome || '',
    situacao: x.situacao_nome || '',
    duvida: pontos.length > 1 && pontos[1].p >= pontos[0].p - 0.1,
  }
}
