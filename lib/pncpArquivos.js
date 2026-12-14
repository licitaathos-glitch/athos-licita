// Busca de documentos publicados no PNCP — propositalmente separado de
// lib/pncp.js (extração principal) para que uma falha ou demora aqui NUNCA
// afete objeto/itens/valor, que já funcionam de forma confiável.
const HEADERS = {
  'Accept': 'application/json',
  'Accept-Language': 'pt-BR,pt;q=0.9',
  'User-Agent': 'Mozilla/5.0 (compatible; AthosLicita/1.0)',
}

// Nunca deixa uma chamada ficar pendurada esperando resposta do PNCP —
// se não responder em 8s, desiste dessa tentativa (mesmo ajuste que
// resolveu o travamento na extração principal).
async function buscarComLimite(url, opcoes = {}, limiteMs = 8000) {
  const controlador = new AbortController()
  const timer = setTimeout(() => controlador.abort(), limiteMs)
  try {
    return await fetch(url, { ...opcoes, signal: controlador.signal })
  } finally {
    clearTimeout(timer)
  }
}

// Mesmo problema da extração: o PNCP responde 301 nesses endereços e o
// "redirect: follow" do Node não estava seguindo. Segue o Location na mão.
async function seguirRedirecionamento(url) {
  let atual = url
  let r = await buscarComLimite(atual, { headers: HEADERS, redirect: 'manual', cache: 'no-store' })
  let saltos = 0
  while (r && [301, 302, 303, 307, 308].includes(r.status) && saltos < 3) {
    const destino = r.headers.get('location')
    if (!destino) break
    const proxima = new URL(destino, atual).toString()
    if (proxima === atual) break
    atual = proxima
    saltos++
    r = await buscarComLimite(atual, { headers: HEADERS, redirect: 'manual', cache: 'no-store' })
  }
  return r
}

async function tentarUmaVez(url) {
  try {
    const r = await seguirRedirecionamento(url)
    if (!r.ok) return { erro: `HTTP ${r.status}` }
    const arr = await r.json()
    const lista = Array.isArray(arr) ? arr : (arr.data || [])
    if (!lista.length) return { erro: 'vazio' }
    return { lista }
  } catch (e) {
    return { erro: e.name === 'AbortError' ? 'sem resposta em 8s' : e.message }
  }
}

// Recebe o CNPJ/ano/sequencial já extraídos e tenta os dois hosts do PNCP
// que publicam documentos, em paralelo, com um único tiro cada (sem os
// retries pesados da extração principal — aqui, se falhar, só o anexo
// automático fica de fora, e a licitação já foi extraída normalmente).
export async function buscarArquivosPNCP({ cnpj, ano, seq }) {
  const bases = [
    `https://pncp.gov.br/pncp-api/v1/orgaos/${cnpj}/compras/${ano}/${parseInt(seq)}`,
    `https://pncp.gov.br/api/pncp/v1/orgaos/${cnpj}/compras/${ano}/${parseInt(seq)}`,
  ]

  const resultados = await Promise.allSettled(
    bases.map(base => tentarUmaVez(base + '/arquivos?pagina=1&tamanhoPagina=50').then(r => ({ base, ...r })))
  )

  const tentativas = []
  for (const res of resultados) {
    if (res.status !== 'fulfilled') { tentativas.push('erro: ' + (res.reason?.message || res.reason)); continue }
    const { base, lista, erro } = res.value
    if (erro) { tentativas.push(`${base.replace('https://pncp.gov.br', '')} → ${erro}`); continue }
    const arquivos = montarArquivos(lista, base)
    if (arquivos.length) return { sucesso: true, arquivos }
  }
  return { sucesso: false, erro: tentativas.join(' · ') || 'PNCP não tem documentos publicados para esta licitação.' }
}

// A lista de documentos do PNCP devolve o campo `url` apontando para uma porta
// interna (https://pncp.gov.br:58442/...), que não aceita conexão de fora. Era
// por isso que TODO download falhava — "Connect Timeout" na Vercel e "URL não é
// permitido no manifesto" no Apps Script — com o PNCP perfeitamente no ar. O
// endereço público do mesmo documento é o mesmo SEM a porta.
export function normalizarUrlPNCP(url) {
  try {
    const u = new URL(url)
    if (u.hostname === 'pncp.gov.br' || u.hostname.endsWith('.pncp.gov.br')) {
      u.port = ''
      u.protocol = 'https:'
      return u.toString()
    }
    return url
  } catch { return url }
}

// O órgão às vezes publica o edital e o termo de referência no PNCP com
// títulos que são só números ("13", "81"). O tipo do documento, porém, vem
// informado à parte (tipoDocumentoNome: "Edital", "Termo de Referência").
// Sem o tipo no nome, a IA não sabia qual era o edital: o Apps Script escolhe
// os 2 PDFs que lê pelo NOME do arquivo, e acabava lendo e-mails e planilhas
// internas no lugar do edital. Aqui o tipo vai na frente do nome quando o
// título ainda não o diz — "Edital - 13.pdf", "Termo de Referência - 81.pdf".
const semAcento = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
export function nomeComTipo(nome, tipo) {
  const n = String(nome || 'documento.pdf').trim()
  const t = String(tipo || '').replace(/[\\/:*?"<>|]/g, '-').trim()
  if (!t || /^outros?\b/i.test(t)) return n
  // Já diz o que é (ex.: "EDITAL 152-2026.pdf", "TR.pdf"): não repete
  const sn = semAcento(n), st = semAcento(t)
  if (sn.includes(st)) return n
  if (st === 'termo de referencia' && /\btr\b|termo\s*de\s*refer|termo_de_refer/.test(sn)) return n
  return `${t} - ${n}`
}

// Normaliza a lista crua do PNCP — usada tanto na busca direta quanto na que
// passa pelo Apps Script, para as duas devolverem exatamente o mesmo formato
export function montarArquivos(lista, base) {
  return (Array.isArray(lista) ? lista : []).map(a => {
    const seqDoc = a.sequencialDocumento ?? a.sequencial ?? ''
    // O endereço montado a partir do número do documento é o público e vale
    // mais que o campo `url` da API (que vem com a porta interna). O `url` só
    // entra quando não há número de documento.
    let url = seqDoc !== '' ? `${base}/arquivos/${seqDoc}` : (a.url || a.uri || '')
    // Às vezes a API devolve só o caminho, sem o domínio — completa aqui
    if (url && !/^https?:\/\//i.test(url)) url = 'https://pncp.gov.br' + (url.startsWith('/') ? '' : '/') + url
    url = normalizarUrlPNCP(url)
    const original = a.nomeArquivo || a.titulo || 'documento.pdf'
    return {
      titulo: a.titulo || a.tipoDocumentoNome || a.tipoDocumentoDescricao || a.nomeArquivo || 'Documento',
      nomeArquivo: nomeComTipo(original, a.tipoDocumentoNome || a.tipoDocumentoDescricao),
      // Nome como veio do PNCP, sem o tipo na frente — serve para reconhecer
      // um anexo antigo (gravado antes desta regra) e trocá-lo pelo novo
      nomeOriginal: original,
      tipo: a.tipoDocumentoNome || a.tipoDocumentoDescricao || '',
      // Data de publicação no PNCP — mostra quando uma versão nova apareceu
      data: String(a.dataPublicacaoPncp || a.dataInclusao || '').slice(0, 10),
      // O órgão pode retirar um documento (substituído por retificação): o PNCP
      // mantém na lista com statusAtivo = false. Esse não é anexado.
      ativo: a.statusAtivo !== false,
      url,
    }
  }).filter(a => a.url && a.ativo)
}

// Extrai {cnpj, ano, seq} do link do edital, na mesma lógica da extração principal
export function parseLinkPNCP(link) {
  let cnpj = '', ano = '', seq = ''
  const m1 = String(link).match(/editais\/(\d{14})\/(\d{4})\/(\d+)/)
  if (m1) { cnpj = m1[1]; ano = m1[2]; seq = m1[3] }
  if (!cnpj) {
    const m2 = String(link).match(/(\d{14})-\d+-(\d+)\/(\d{4})/)
    if (m2) { cnpj = m2[1]; seq = String(parseInt(m2[2])); ano = m2[3] }
  }
  return cnpj && ano && seq ? { cnpj, ano, seq } : null
}
