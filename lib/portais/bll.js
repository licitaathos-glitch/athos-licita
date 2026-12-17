// Leitura da página pública de um processo na BLL Compras
// (bllcompras.com/Process/ProcessView?param1=...).
//
// A aba "Informações" vem pronta no HTML: órgão, nº do edital, processo,
// modalidade, datas (início/fim do recebimento de propostas, início da
// disputa), valor total, objeto, modo de disputa. LOTES, ITENS e ARQUIVOS a
// BLL só entrega depois de um captcha — não são lidos aqui; vêm do PNCP, onde
// o edital também é publicado (art. 54 da Lei 14.133/2021).
import { parse } from 'node-html-parser'

export const ehLinkBLL = link => /(^|\.)bllcompras\.com$|(^|\.)bll\.org\.br$/i.test(hostDe(link)) && /ProcessView/i.test(String(link))

function hostDe(link) { try { return new URL(String(link).trim()).hostname } catch { return '' } }

// "30/12/2026 08:30" → "2026-12-30T08:30"
function dataBRparaISO(v) {
  const m = String(v || '').match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/)
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4] || '00'}:${m[5] || '00'}` : ''
}
// "R$ 237.803,0200" → 237803.02
function valorBR(v) {
  const s = String(v || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')
  const n = parseFloat(s)
  return isFinite(n) ? Math.round(n * 100) / 100 : ''
}
const MODALIDADES = {
  'PREGÃO ELETRÔNICO': 'Pregão Eletrônico', 'DISPENSA ELETRÔNICA': 'Dispensa Eletrônica',
  'CONCORRÊNCIA ELETRÔNICA': 'Concorrência Eletrônica', 'CREDENCIAMENTO': 'Credenciamento',
  'LEILÃO ELETRÔNICO': 'Leilão Eletrônico', 'SELEÇÃO PÚBLICA': 'Seleção Pública',
}

export async function lerBLL(link, ms = 15000) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), ms)
  let html = ''
  try {
    const r = await fetch(String(link).trim(), {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AthosLicita/1.0)', 'Accept': 'text/html', 'Accept-Language': 'pt-BR' },
      redirect: 'follow', cache: 'no-store', signal: ctl.signal,
    })
    if (!r.ok) return { sucesso: false, erro: `a BLL respondeu HTTP ${r.status}` }
    html = await r.text()
  } catch (e) {
    return { sucesso: false, erro: e.name === 'AbortError' ? 'a BLL não respondeu a tempo' : 'não consegui abrir a página da BLL (' + e.message + ')' }
  } finally { clearTimeout(t) }

  const doc = parse(html)
  const val = id => {
    const el = doc.querySelector('#' + id)
    if (!el) return ''
    return String(el.tagName === 'TEXTAREA' ? el.text : (el.getAttribute('value') ?? '')).replace(/\s+/g, ' ').trim()
  }
  const orgao = val('Organization')
  const numero = val('Number')
  if (!orgao && !numero) {
    return { sucesso: false, erro: 'a página da BLL não trouxe os dados do processo (o link pode ter expirado — copie de novo pela busca da BLL)' }
  }
  const modalidadeBLL = val('Modality').toUpperCase()
  // Cidade-UF aparece no título ou em algum texto da página ("COTIA-SP")
  const ufTexto = (html.match(/\b[A-ZÀ-Ú ]{3,}-(AC|AL|AM|AP|BA|CE|DF|ES|GO|MA|MG|MS|MT|PA|PB|PE|PI|PR|RJ|RN|RO|RR|RS|SC|SE|SP|TO)\b/) || [])[1] || ''

  return {
    sucesso: true,
    dados: {
      orgao,
      numeroEdital: numero,
      processo: val('AdmNumber'),
      modalidade: MODALIDADES[modalidadeBLL] || (modalidadeBLL ? modalidadeBLL.charAt(0) + modalidadeBLL.slice(1).toLowerCase() : ''),
      fase: val('Status'),
      portal: 'BLL',
      objeto: val('ProductOrService'),
      valorEstimado: valorBR(val('TotalBaseValue')),
      dataAberturaISO: dataBRparaISO(val('ProposalReceivingStart')),
      dataLimiteISO: dataBRparaISO(val('ProposalAnalysisStart')),   // fim do recebimento de propostas
      dataSessaoISO: dataBRparaISO(val('DisputeStart')),            // início da disputa
      fimImpugnacao: val('ImpeachmentEndTime'),
      fimEsclarecimento: val('ClarifyEndTime'),
      modoDisputa: val('ClosingKind'),
      exclusivoME: val('IsMeExclusive'),
      uf: ufTexto,
      email: val('OrgEmail'),
      telefone: val('OrgPhone'),
      link: String(link).trim(),
    },
  }
}
