// Lê os grupos/lotes do texto copiado da página do portal.
//
// No Compras.gov.br a lista de itens por grupo só sai de uma API protegida
// por captcha — o servidor da plataforma não tem como consultar. Mas a página
// que o usuário já tem aberta mostra tudo: basta Ctrl+A, Ctrl+C e colar.
//
// Entende, por exemplo (Compras.gov.br, "Acompanhar Contratação"):
//   GRUPO 1 | 25 itens
//   ...
//   GRUPO 2 | 28 itens
// e, se o grupo estiver expandido, as linhas de item ("1 AR CONDICIONADO …").
// Também serve para "LOTE 01", "Lote 2 - …", "Grupo II" e "Item 3" de outros portais.
//
// Devolve [{ nome, qtd, itens: [números] }] na ordem da página, ou [] se não achar.

const ROMANOS = { I: 1, V: 5, X: 10, L: 50 }
function deRomano(s) {
  let t = 0
  const r = String(s).toUpperCase()
  for (let i = 0; i < r.length; i++) {
    const v = ROMANOS[r[i]] || 0, prox = ROMANOS[r[i + 1]] || 0
    t += v < prox ? -v : v
  }
  return t
}

export function lerGruposDoTexto(texto) {
  const linhas = String(texto || '').split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const grupos = []
  let atual = null
  for (const l of linhas) {
    const g = l.match(/^(?:grupo|lote)\s*(?:n[º°o.]*\s*)?(\d{1,3}|[IVXL]{1,6})\b\s*(?:[|\-–:]\s*(\d{1,4})\s*ite(?:m|ns)\b)?/i)
    if (g) {
      const nome = /^\d+$/.test(g[1]) ? String(parseInt(g[1], 10)) : String(deRomano(g[1]) || g[1].toUpperCase())
      atual = grupos.find(x => x.nome === nome)
      if (!atual) { atual = { nome, qtd: g[2] ? parseInt(g[2], 10) : null, itens: [] }; grupos.push(atual) }
      else if (g[2] && !atual.qtd) atual.qtd = parseInt(g[2], 10)
      continue
    }
    if (!atual) continue
    // Linha de item: "12 AR CONDICIONADO …", "Item 12 - …", "12 - Descrição"
    const it = l.match(/^(?:item\s*)?(\d{1,4})\s*(?:[-–.)]\s*)?[A-Za-zÀ-ú]/i)
    if (it && !/^\d+\s*ite(?:m|ns)\b/i.test(l)) {
      const n = parseInt(it[1], 10)
      if (!atual.itens.includes(n)) atual.itens.push(n)
    }
  }
  return grupos.filter(g => g.qtd || g.itens.length)
}

// Aplica aos itens (ordenados pelo nº). Grupo com os números dos itens
// listados usa os números; os demais são preenchidos pela quantidade, na
// ordem, com os itens que sobraram. Devolve { itens, aviso } ou { erro }.
export function aplicarGruposLidos(itensOrdenados, grupos) {
  if (!grupos.length) return { erro: 'Não achei "GRUPO 1 | 25 itens" nem "Lote 1" no texto colado.' }
  const porNumero = {}
  grupos.forEach(g => g.itens.forEach(n => { porNumero[n] = g.nome }))
  let novos = itensOrdenados.map(it => {
    const g = porNumero[parseInt(it.numero, 10)]
    return g ? { ...it, grupo: g } : it
  })
  // Grupos só com quantidade: pega os itens ainda sem grupo deste texto, na ordem
  const usados = new Set(Object.keys(porNumero).map(Number))
  let fila = novos.map((it, i) => i).filter(i => !usados.has(parseInt(novos[i].numero, 10)))
  const avisos = []
  for (const g of grupos) {
    if (g.itens.length) {
      if (g.qtd && g.itens.length < g.qtd) avisos.push(`Grupo ${g.nome}: a página listou ${g.itens.length} de ${g.qtd} itens`)
      continue
    }
    const pega = fila.splice(0, g.qtd)
    pega.forEach(i => { novos[i] = { ...novos[i], grupo: g.nome } })
    if (pega.length < g.qtd) avisos.push(`Grupo ${g.nome}: faltaram ${g.qtd - pega.length} itens na licitação`)
  }
  const total = grupos.reduce((a, g) => a + (g.qtd || g.itens.length), 0)
  if (total !== itensOrdenados.length) avisos.push(`a página soma ${total} itens e a licitação tem ${itensOrdenados.length}`)
  return { itens: novos, aviso: avisos.length ? ' Atenção: ' + avisos.join('; ') + '.' : '' }
}
