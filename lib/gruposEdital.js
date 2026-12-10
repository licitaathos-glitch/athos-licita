// Descobre o grupo/lote de cada item lendo o TEXTO do edital ou do termo de
// referência (PDF já convertido em texto).
//
// Nenhuma fonte de dados informa o grupo: o PNCP não tem o campo, a API de
// Dados Abertos do Compras.gov.br devolve numeroGrupo = 0 e a tela do
// Compras.gov.br usa uma API com captcha. Mas o edital sempre traz a tabela:
//
//   GRUPO 1
//   ITEM CATSER DESCRIÇÃO UNID QTD VALOR
//   1 21695 Ar condicionado ... Unidade 241 R$ 1.396,66
//   ...
//   GRUPO 2
//   26 ...
//
// Para não confundir o "1" de um item com o "1." de uma cláusula, só vale a
// linha que começa com o nº do item E traz logo depois a quantidade ou o
// valor unitário que o PNCP informou para ESSE item. O grupo é o último
// cabeçalho "GRUPO n" / "LOTE n" antes dessa linha. Quem usa decide se o
// resultado cobre itens suficientes para ser aplicado.

const ROMANOS = { I: 1, V: 5, X: 10, L: 50 }
function nomeGrupo(s) {
  if (/^\d+$/.test(s)) return String(parseInt(s, 10))
  let t = 0
  const r = s.toUpperCase()
  for (let i = 0; i < r.length; i++) {
    const v = ROMANOS[r[i]] || 0, prox = ROMANOS[r[i + 1]] || 0
    t += v < prox ? -v : v
  }
  return t ? String(t) : r
}

// 1559 → aceita "1559", "1.559", "1559,00", "1.559,00"
function padraoQuantidade(q) {
  const n = Number(String(q).replace(',', '.'))
  if (!isFinite(n) || n <= 0) return null
  const inteiro = Math.trunc(n)
  if (n !== inteiro) {
    const dec = String(n).split('.')[1]
    return new RegExp(`(?<![\\d.,])${milhar(inteiro)},${dec}0*(?![\\d])`)
  }
  if (inteiro < 10) return null // "1", "2"… aparecem em todo lugar: não serve de prova
  return new RegExp(`(?<![\\d.,])${milhar(inteiro)}(?:,0+)?(?![\\d]|,\\d)`)
}
function milhar(inteiro) {
  const s = String(inteiro)
  if (s.length <= 3) return s
  const partes = []
  for (let i = s.length; i > 0; i -= 3) partes.unshift(s.slice(Math.max(0, i - 3), i))
  return partes.join('\\.?')
}
// 1396.66 → "1.396,66" ou "1396,66" (com ou sem "R$")
function padraoPreco(v) {
  const n = Number(v)
  if (!isFinite(n) || n <= 0) return null
  const [int, dec = ''] = n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '').split('.')
  const d = (dec + '00').slice(0, Math.max(2, dec.length))
  return new RegExp(`(?<![\\d.,])${milhar(Number(int))},${d}0*(?!\\d)`)
}

export function gruposNoTexto(texto, itens) {
  const t = String(texto || '').replace(/\r/g, '')
  const cabecalhos = []
  const reCab = /(?:^|[\n\s])(?:GRUPO|LOTE)\s*(?:N[º°o.]*\s*)?(0*\d{1,3}|[IVXL]{1,6})(?=[\s:\-–.|)]|$)/gi
  let m
  while ((m = reCab.exec(t))) cabecalhos.push({ pos: m.index, nome: nomeGrupo(m[1]) })
  if (!cabecalhos.length) return { mapa: {}, cobertos: 0, grupos: [] }

  const grupoAntes = pos => {
    let g = null
    for (const c of cabecalhos) { if (c.pos < pos) g = c; else break }
    return g
  }
  const proximoCab = pos => { const c = cabecalhos.find(x => x.pos > pos); return c ? c.pos : t.length }

  const mapa = {}
  for (const it of itens) {
    const n = parseInt(it.numero, 10)
    if (!n) continue
    const pq = padraoQuantidade(it.quantidade)
    const pp = padraoPreco(it.valorUnitarioRef)
    if (!pq && !pp) continue
    const votos = {}
    for (const estrito of [true, false]) {
      const re = estrito
        ? new RegExp(`(?:^|\\n)[ \\t]*(?:item[ \\t]*)?0*${n}(?=[\\s.)\\-–|])`, 'gi')
        : new RegExp(`(?:^|\\s)(?:item\\s*)?0*${n}(?=\\s)`, 'gi')
      let c
      while ((c = re.exec(t))) {
        const fim = Math.min(c.index + 700, proximoCab(c.index + 1))
        const janela = t.slice(c.index, fim)
        // corta na linha do próximo item, para não pegar a quantidade dele
        const prox = janela.slice(3).search(new RegExp(`\\n[ \\t]*(?:item[ \\t]*)?0*${n + 1}(?=[\\s.)\\-–|])`, 'i'))
        const trecho = prox >= 0 ? janela.slice(0, prox + 3) : janela
        const prova = (pp && pp.test(trecho) ? 2 : 0) + (pq && pq.test(trecho) ? 1 : 0)
        if (!prova) continue
        const g = grupoAntes(c.index)
        if (!g) continue
        votos[g.nome] = (votos[g.nome] || 0) + prova
      }
      if (Object.keys(votos).length) break
    }
    const melhor = Object.entries(votos).sort((a, b) => b[1] - a[1])[0]
    if (melhor) mapa[String(n)] = melhor[0]
  }
  const grupos = [...new Set(Object.values(mapa))]
  return { mapa, cobertos: Object.keys(mapa).length, grupos }
}
