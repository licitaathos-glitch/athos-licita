import { montarConsultas, consolidar, detectarPortal, PNCP_BASE, itemPNCPParaCruzamento } from './pncpComum'
export { MODALIDADES, UFS } from './pncpComum'

const HEADERS = {
  'Accept': 'application/json',
  'Accept-Language': 'pt-BR,pt;q=0.9',
  'User-Agent': 'Mozilla/5.0 (compatible; AthosLicita/1.0)',
}

const espera = ms => new Promise(r => setTimeout(r, ms))

// Busca no PNCP a partir do servidor. Pode falhar com HTTP 429 porque o IP de
// saída da Vercel é compartilhado — nesse caso o front refaz a busca pelo navegador.
// maxPaginas: a tela usa 2 (rápido); o cruzamento diário pede mais, para não
// perder edital em estado com muita publicação. prazoMs: teto de tempo — ao
// esgotar, devolve o que já juntou (e avisa no diagnóstico).
// paralelo: quantas chamadas ao PNCP correm ao mesmo tempo. A fila é de
// PÁGINAS, não de consultas: a página 1 de cada estado × modalidade revela o
// total, e as páginas seguintes entram na mesma fila — assim um estado grande
// (SP) não segura os outros. Em fila única, 30 dias × 5 estados × 2 modalidades
// passava do limite da Vercel e a tela recebia a página de erro dela.
// maxPaginas: teto por consulta (50 editais por página).
// prazoMs: teto de tempo — ao esgotar, devolve o que já juntou (parcial).
export async function buscarPNCP({ dias = 3, ufs = ['RJ'], modalidades = [6, 8], termo = '', uasg = '', cnpjOrgao = '', maxPaginas = 2, prazoMs = 0, paralelo = 1, modo = 'publicacao' }) {
  const { consultas, periodo } = montarConsultas({ dias, ufs, modalidades, uasg, cnpjOrgao, maxPaginas, modo })
  const brutos = []
  const diagnostico = []
  let houve429 = false
  const inicio = Date.now()
  const esgotou = () => prazoMs && Date.now() - inicio > prazoMs
  const rotulo = c => `${c.uf || 'unidade'}/mod${c.mod}`

  const fila = consultas.map(c => ({ c, pagina: 1, tentativas: 0 }))
  let emAndamento = 0, puladas = 0

  const processar = async tarefa => {
    const { c, pagina } = tarefa
    try {
      const { resposta: r, erro } = await buscarSeguindo(c.urlDe(pagina))
      if (!r) { diagnostico.push(`${rotulo(c)} p${pagina}: sem resposta do PNCP${erro ? ' (' + erro + ')' : ''}`); return }
      if (r.status === 204) { if (pagina === 1) diagnostico.push(`${rotulo(c)}: sem resultados`); return }
      if (r.status === 429) {
        houve429 = true
        if (tarefa.tentativas < 2) { tarefa.tentativas++; await espera(1500 * tarefa.tentativas); fila.push(tarefa); return }
        diagnostico.push(`${rotulo(c)} p${pagina}: HTTP 429 (limite por IP do servidor)`)
        return
      }
      if (!r.ok) {
        const corpo = await r.text().catch(() => '')
        diagnostico.push(`${rotulo(c)} p${pagina}: HTTP ${r.status} ${corpo.slice(0, 100)}`)
        return
      }
      const json = await r.json()
      const itens = Array.isArray(json) ? json : (json.data || json.content || [])
      itens.forEach(item => brutos.push({ item, uf: c.uf }))
      if (pagina === 1) {
        const total = json.totalPaginas || json.totalPages || 1
        const ate = Math.min(total, c.maxPaginas)
        for (let p = 2; p <= ate; p++) fila.push({ c, pagina: p, tentativas: 0 })
        if (total > c.maxPaginas) diagnostico.push(`${rotulo(c)}: ${total} páginas, lidas ${c.maxPaginas} (${c.maxPaginas * 50} editais)`)
      }
    } catch (e) {
      diagnostico.push(`${rotulo(c)} p${pagina}: ${e.message}`)
    }
  }

  const trabalhador = async () => {
    while (fila.length || emAndamento > 0) {
      if (!fila.length) { await espera(60); continue }
      const tarefa = fila.shift()
      if (esgotou()) { puladas++; continue }
      emAndamento++
      try { await processar(tarefa) } finally { emAndamento-- }
      await espera(150)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, paralelo) }, trabalhador))

  const parcial = puladas > 0
  if (parcial) diagnostico.unshift(`tempo esgotado — ${puladas} página(s) do PNCP ficaram sem consultar; reduza o período ou os estados`)

  return { resultados: consolidar(brutos, termo), diagnostico, periodo, houve429, parcial }
}

// Itens de uma contratação, a partir do nº de controle PNCP
// (CNPJ-1-SEQUENCIAL/ANO). Usado pelo cruzamento: precisa ser rápido e nunca
// travar — uma página de até 500 itens, dois hosts, timeout por chamada.
// Devolve null quando o PNCP não respondeu (diferente de [] = não tem itens).
export async function buscarItensCompra(numeroPNCP) {
  const m = String(numeroPNCP || '').match(/^(\d{14})-\d+-(\d+)\/(\d{4})$/)
  if (!m) return null
  const [, cnpj, seq, ano] = m
  const caminhos = [
    `https://pncp.gov.br/api/pncp/v1/orgaos/${cnpj}/compras/${ano}/${parseInt(seq, 10)}/itens?pagina=1&tamanhoPagina=500`,
    `https://pncp.gov.br/pncp-api/v1/orgaos/${cnpj}/compras/${ano}/${parseInt(seq, 10)}/itens?pagina=1&tamanhoPagina=500`,
  ]
  for (const url of caminhos) {
    const { resposta: r } = await buscarSeguindo(url)
    if (!r) continue
    if (r.status === 204) return []
    if (!r.ok) continue
    try {
      const arr = await r.json()
      const lista = Array.isArray(arr) ? arr : (arr.data || arr.content || arr.itens || [])
      return lista.map(itemPNCPParaCruzamento)
    } catch { continue }
  }
  return null
}


// O PNCP responde 301/302 em vários endpoints. Alguns ambientes não seguem
// automaticamente (ou perdem os cabeçalhos no salto), então seguimos na mão.
// Nunca deixa uma única chamada ficar pendurada esperando resposta —
// se o PNCP não responder em 8s, desiste dessa tentativa e segue adiante,
// em vez de arriscar a função inteira ser matada pela Vercel por timeout.
async function fetchComLimite(url, opcoes = {}, limiteMs = 8000) {
  const controlador = new AbortController()
  const timer = setTimeout(() => controlador.abort(), limiteMs)
  try {
    return await fetch(url, { ...opcoes, signal: controlador.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function buscarSeguindo(url) {
  let r, ultimoErro = '', urlFinal = url
  for (let t = 0; t < 2; t++) {
    urlFinal = url
    try {
      r = await fetchComLimite(urlFinal, { headers: HEADERS, redirect: 'manual', cache: 'no-store' }, 9000)

      // O PNCP responde 301 nesses endereços e o "redirect: follow" do Node não
      // estava seguindo (a resposta voltava como 301 mesmo), então a extração
      // falhava sem tentar o destino. Seguimos o Location na mão, no máximo
      // três saltos, e guardamos onde parou para o diagnóstico.
      let saltos = 0
      while (r && [301, 302, 303, 307, 308].includes(r.status) && saltos < 3) {
        const destino = r.headers.get('location')
        // 301 sem Location é beco sem saída: registra para aparecer no
        // diagnóstico em vez de sumir como um 301 qualquer
        if (!destino) { ultimoErro = 'redirecionou sem informar o destino (301 sem Location)'; break }
        const proxima = new URL(destino, urlFinal).toString()
        if (proxima === urlFinal) break // redireciona para si mesmo: não adianta insistir
        urlFinal = proxima
        saltos++
        r = await fetchComLimite(urlFinal, { headers: HEADERS, redirect: 'manual', cache: 'no-store' }, 9000)
      }
    } catch (e) {
      r = null // esgotou o tempo ou a conexão falhou — trata como "sem resposta"
      ultimoErro = e.name === 'AbortError' ? 'timeout' : (e.cause?.message || e.cause?.code || e.message || 'falha de conexão')
    }
    if (r && r.status !== 429) break
    if (t < 1) await espera(700) // tenta de novo tanto em 429 quanto em timeout/sem resposta
  }
  return { resposta: r || null, urlFinal, erro: ultimoErro }
}

export async function extrairPorLink(link) {
  let cnpj = '', ano = '', seq = ''
  const m1 = String(link).match(/editais\/(\d{14})\/(\d{4})\/(\d+)/)
  if (m1) { cnpj = m1[1]; ano = m1[2]; seq = m1[3] }
  if (!cnpj) {
    const m2 = String(link).match(/(\d{14})-\d+-(\d+)\/(\d{4})/)
    if (m2) { cnpj = m2[1]; seq = String(parseInt(m2[2])); ano = m2[3] }
  }
  if (!cnpj || !ano || !seq) {
    return { sucesso: false, erro: 'Link não reconhecido. Use o formato pncp.gov.br/app/editais/CNPJ/ANO/SEQUENCIAL.' }
  }

  const caminhos = [
    `https://pncp.gov.br/pncp-api/v1/orgaos/${cnpj}/compras/${ano}/${parseInt(seq)}`,
    `https://pncp.gov.br/api/pncp/v1/orgaos/${cnpj}/compras/${ano}/${parseInt(seq)}`,
    `https://pncp.gov.br/api/consulta/v1/orgaos/${cnpj}/compras/${ano}/${parseInt(seq)}`,
  ]

  const inicio = Date.now()
  // Nunca deixa a extração como um todo passar disso — a Vercel mata a
  // função aos 60s sem dó, então paramos bem antes e devolvemos o que já
  // temos (mesmo sem os itens) em vez de arriscar não devolver nada.
  const dentroDoPrazo = () => Date.now() - inicio < 25000

  try {
    let r = null, urlCompra = caminhos[0]
    const tentados = []
    for (const candidato of caminhos) {
      if (!dentroDoPrazo()) { tentados.push('tempo esgotado antes de terminar de tentar os endereços da compra'); break }
      const { resposta, urlFinal, erro: erroConexao } = await buscarSeguindo(candidato)
      if (resposta && resposta.ok) { r = resposta; urlCompra = urlFinal; break }
      const destino = urlFinal !== candidato
        ? ` (redirecionou para ${urlFinal.replace('https://pncp.gov.br', '')})`
        : (erroConexao ? ` (${erroConexao})` : '')
      tentados.push(`${candidato.replace('https://pncp.gov.br', '')} → HTTP ${resposta ? resposta.status : 'sem resposta (' + (erroConexao || 'falha de conexão') + ')'}${destino}`)
    }

    if (!r) {
      // Distingue os três casos, porque a saída é diferente em cada um:
      // 404 = o link aponta para algo que o PNCP não tem nessa rota;
      // 429 = limite de requisições, basta esperar;
      // sem resposta = instabilidade de rede entre a Vercel e o PNCP.
      const status429 = tentados.some(t => t.includes('429'))
      const so404 = tentados.length > 0 && tentados.every(t => t.includes('404'))
      const semResposta = tentados.some(t => t.includes('sem resposta'))
      return {
        sucesso: false,
        erro: status429
          ? 'O PNCP recusou por limite de requisições. Espere um minuto e tente de novo.'
          : so404
            ? 'O PNCP não tem essa contratação no endereço do link (erro 404). Confira o número no link — CNPJ do órgão, ano e sequencial.'
            : semResposta
              ? 'O PNCP não respondeu (instabilidade da rede, não é problema do link). Tente de novo em alguns instantes; os dados já preenchidos continuam valendo.'
              : 'Não foi possível obter os dados no PNCP. Confira o link ou preencha manualmente.',
        detalhe: tentados,
      }
    }
    const d = await r.json()

    // Itens: tenta o host que já funcionou para a compra, e o outro host como
    // alternativa — sem repetir o mesmo endereço à toa (isso só custa tempo).
    // O PNCP pagina a lista de itens: pedir só a página 1 cortava a licitação
    // em 500 itens (o tamanho de página usado), descartando o resto em
    // silêncio — foi o que aconteceu com uma licitação de 743 itens. Agora
    // busca página a página até acabar, com um teto de segurança bem acima
    // de qualquer edital real, e sem estourar o tempo da função.
    let itens = []
    const diagItens = []
    const outroHost = urlCompra === caminhos[0] ? caminhos[1] : caminhos[0]
    const TAM_PAGINA_ITENS = 500
    const MAX_PAGINAS_ITENS = 10 // até 5000 itens
    const mapearItens = lista => lista.map(it => ({
      numero: it.numeroItem ?? it.numero ?? '',
      // Licitações por grupo/lote: o PNCP nem sempre expõe isso de forma
      // padronizada, então tentamos os nomes de campo mais prováveis —
      // se nenhum vier preenchido, o campo fica em branco para preencher à mão
      grupo: it.grupo ?? it.numeroGrupo ?? it.tituloGrupo ?? it.grupoNome ?? '',
      descricao: it.descricao || it.descricaoItem || it.materialOuServicoNome || '',
      quantidade: it.quantidade ?? it.quantidadeItem ?? '',
      unidade: it.unidadeMedida?.nomeSingular || it.unidadeMedida || it.unidadeFornecimento || 'UN',
      valorUnitarioRef: it.valorUnitarioEstimado ?? it.valorUnitario ?? '',
    }))

    if (!dentroDoPrazo()) {
      diagItens.push('tempo esgotado antes de buscar os itens — dados básicos extraídos, preencha os itens manualmente ou tente novamente')
    } else {
      for (const base of [urlCompra, outroHost]) {
        if (itens.length) break // já achamos os itens no host anterior
        let pagina = 1, totalPaginas = 1, acumulado = []
        while (pagina <= totalPaginas && pagina <= MAX_PAGINAS_ITENS) {
          if (!dentroDoPrazo()) { diagItens.push(`tempo esgotado — parou na página ${pagina} de itens`); break }
          const rota = `${base}/itens?pagina=${pagina}&tamanhoPagina=${TAM_PAGINA_ITENS}`
          try {
            const { resposta: ri } = await buscarSeguindo(rota)
            if (!ri || !ri.ok) { diagItens.push(`${rota.replace('https://pncp.gov.br', '')} → HTTP ${ri ? ri.status : 'sem resposta'}`); break }
            const arr = await ri.json()
            const lista = Array.isArray(arr) ? arr : (arr.data || arr.content || arr.itens || [])
            if (!lista.length) { if (pagina === 1) diagItens.push(`${rota.replace('https://pncp.gov.br', '')} → vazio`); break }
            acumulado = acumulado.concat(lista)
            // Nem toda resposta informa o total de páginas — quando não informa,
            // uma página cheia é sinal de que pode haver mais uma
            totalPaginas = arr.totalPaginas || arr.totalPages || (lista.length < TAM_PAGINA_ITENS ? pagina : pagina + 1)
            pagina++
          } catch (e) {
            diagItens.push(`${rota.replace('https://pncp.gov.br', '')} → ${e.message}`)
            break
          }
        }
        if (acumulado.length) itens = mapearItens(acumulado)
      }
    }

    const toISO = s => {
      const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})[T\s]?(\d{2}:\d{2})?/)
      return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00:00'}` : ''
    }

    return { sucesso: true, dados: {
      numeroPNCP: d.numeroControlePNCP || `${cnpj}-1-${seq}/${ano}`,
      numeroEdital: d.numeroCompra ? `${d.numeroCompra}/${ano}` : (d.processo || ''),
      objeto: d.objetoCompra || '',
      modalidade: d.modalidadeNome || '',
      portal: detectarPortal(d.linkSistemaOrigem),
      orgao: d.orgaoEntidade?.razaoSocial || '',
      uasg: d.unidadeOrgao?.codigoUnidade || d.orgaoSubRogado?.codigoUnidade || '',
      uf: d.unidadeOrgao?.ufSigla || '',
      valorEstimado: d.valorTotalEstimado || '',
      dataAberturaISO: toISO(d.dataAberturaProposta),
      dataLimiteISO: toISO(d.dataEncerramentoProposta),
      srp: d.srp === true ? 'Sim' : 'Não',
      link: d.linkSistemaOrigem || link,
      itens,
      diagItens,
    }}
  } catch (e) {
    // Mesmo no erro inesperado, devolve o que já foi tentado — sem isso a tela
    // mostra só a mensagem genérica e não dá para saber o que aconteceu.
    return { sucesso: false, erro: 'Erro ao consultar o PNCP: ' + e.message, detalhe: [`${cnpj}/${ano}/${parseInt(seq)}`] }
  }
}
