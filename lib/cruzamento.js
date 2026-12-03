// Cruzamento das licitações publicadas no PNCP com o que cada empresa vende.
//
// Funções PURAS — rodam no servidor (cron diário, botão "Cruzar agora") e no
// navegador (busca manual da tela de Oportunidades), sem acesso à planilha.
// Quem chama entrega os dados já lidos.
//
// Três cruzamentos:
//   1. Empresa × PNCP ........ perfil salvo (palavras-chave no objeto e nos
//                               ITENS, CATMAT/CATSER, exclusões, faixa de valor)
//   2. Histórico × PNCP ...... itens que a empresa já cotou, venceu ou tem em
//                               ata, comparados com os itens do edital novo
//   3. PNCP × plataforma ..... o edital já está cadastrado? foi descartado?
//                               já disputamos com essa UASG / esse órgão?

import { faseInferida } from './fases'
import { precoLance, precoProposta } from './preco'
import { resultadoItem } from './relatorio'

// ── Texto ────────────────────────────────────────────────────────────────────

export const semAcento = s => String(s || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')

// Palavras que aparecem em quase toda descrição e não dizem O QUE é o item.
const PARADAS = new Set(`
de da do das dos para pra com sem por pelo pela pelos pelas em no na nos nas ao aos
e ou a o as os um uma uns umas que se sua seu suas seus este esta esse essa isso
tipo cor marca modelo referencia ref unidade und un und. cx caixa pacote pct frasco
conforme especificacao especificacoes especificado termo edital anexo item itens lote
grupo aquisicao contratacao registro preco precos eventual eventuais futura futuras
fornecimento empresa especializada objeto quantidade minimo minima maximo maxima
aproximadamente aprox medida medidas cada outro outros outra outras demais etc tamanho
material materiais servico servicos produto produtos entrega prazo garantia validade
devera deve devem possuir possua contendo contem composto composicao apresentar
acordo norma normas abnt inmetro nbr padrao qualidade primeira linha novo nova
mesmo mesma entre sobre ate apos mais menos muito bem como tambem sendo ser ter
original compativel similar equivalente generico nacional importado
`.split(/\s+/).filter(Boolean))

// Plural/singular simplificado — o suficiente para "canetas" casar com "caneta",
// "cartões" com "cartão" e "papéis" com "papel".
function radical(p) {
  if (p.length <= 4) return p
  if (p.endsWith('oes') || p.endsWith('aes')) return p.slice(0, -3) + 'ao'
  if (p.endsWith('ais')) return p.slice(0, -3) + 'al'
  if (p.endsWith('uis')) return p.slice(0, -3) + 'ul'
  if (p.endsWith('eis')) return p.slice(0, -3) + 'el'
  if (p.endsWith('ns')) return p.slice(0, -2) + 'm'
  if (p.endsWith('s')) return p.slice(0, -1)
  return p
}

// "Papel sulfite A4, 75g/m², caixa com 10 resmas" → ['papel','sulfite','a4','75g','resma']
export function tokensDe(texto, limite = 0) {
  const brutos = semAcento(texto).replace(/[^a-z0-9]+/g, ' ').split(' ')
  const saida = []
  for (const b of brutos) {
    if (!b) continue
    const temLetra = /[a-z]/.test(b), temDigito = /\d/.test(b)
    if (!temLetra) continue                                  // número puro não identifica item
    if (b.length < 3 && !(temLetra && temDigito)) continue    // "a4" fica; "de" sai
    if (PARADAS.has(b)) continue
    const r = radical(b)
    if (!saida.includes(r)) saida.push(r)
    if (limite && saida.length >= limite) break
  }
  return saida
}

// Só o começo da descrição: é ali que está o QUE é o item ("Cadeira giratória
// com braço..."). O resto costuma ser especificação genérica (aço, cor,
// dimensões) que faria itens diferentes parecerem iguais.
const CABECA = 12

// Semelhança entre dois itens: quantos termos da cabeça os dois compartilham,
// sobre o tamanho do menor. Exige pelo menos 2 termos em comum E que o
// primeiro termo (o "núcleo" — cadeira, papel, caneta) do menor esteja no outro.
export function semelhanca(tokA, tokB) {
  if (!tokA.length || !tokB.length) return 0
  const [menor, maior] = tokA.length <= tokB.length ? [tokA, tokB] : [tokB, tokA]
  const setMaior = new Set(maior)
  if (!setMaior.has(menor[0])) return 0
  let comum = 0, codigo = false
  for (const t of menor) {
    if (!setMaior.has(t)) continue
    comum++
    // Código de modelo/referência em comum ("85a", "ce285a", "26/6") é forte
    // sinal de ser o mesmo produto, mesmo com o resto da descrição diferente
    if (t.length >= 3 && /\d/.test(t) && /[a-z]/.test(t)) codigo = true
  }
  if (comum < 2 && !(menor.length === 1 && comum === 1 && menor[0].length >= 6)) return 0
  const s = comum / menor.length
  return codigo ? Math.max(s, LIMIAR_HISTORICO) : s
}

export const LIMIAR_HISTORICO = 0.6

const listaDe = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean)
const num = v => {
  if (typeof v === 'number') return v
  const s = String(v || '').replace(/[^\d,.-]/g, '')
  if (!s) return 0
  // "1.234,56" → 1234.56 ; "1234.56" → 1234.56
  return Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s) || 0
}

function parseJson(t) {
  try { const a = JSON.parse(t || '[]'); return Array.isArray(a) ? a : [] } catch { return [] }
}

// ── 2. Histórico da empresa ──────────────────────────────────────────────────

const PESO_ORIGEM = { venceu: 3, ata: 3, cotou: 1 }

// licitacoes: linhas da aba Licitacoes JÁ da empresa, com `itens` em array
// (quem lê da planilha remonta o itensJson antes). atas: linhas da aba Atas da
// empresa (itensJson cru). Devolve uma entrada por item distinto, ficando com
// a mais forte (venceu/ata > cotou) e, empatando, a mais recente.
export function montarHistorico(licitacoes = [], atas = []) {
  const porChave = new Map()
  const guardar = e => {
    e.tok = tokensDe(e.descricao, CABECA)
    if (e.tok.length < 1) return
    const chave = e.tok.join(' ')
    const atual = porChave.get(chave)
    if (!atual || PESO_ORIGEM[e.origem] > PESO_ORIGEM[atual.origem] ||
        (PESO_ORIGEM[e.origem] === PESO_ORIGEM[atual.origem] && (e.ordem || 0) > (atual.ordem || 0))) {
      porChave.set(chave, e)
    }
  }

  for (const l of licitacoes) {
    if (faseInferida(l) === 'Excluida') continue
    const itens = Array.isArray(l.itens) ? l.itens : parseJson(l.itensJson)
    const ordem = Date.parse(String(l.salvoEm || '').replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1')) || 0
    for (const it of itens) {
      if (!it || !String(it.descricao || '').trim()) continue
      // Só conta o que a empresa realmente precificou ou disputou — item que
      // veio do PNCP e nunca foi analisado não é histórico de venda.
      if (it.participar !== true) continue
      const res = resultadoItem(it, l)
      const valorLance = precoLance(it), valorProposta = precoProposta(it)
      if (res !== 'ganho' && !valorProposta && !num(it.lanceFinal)) continue
      guardar({
        descricao: String(it.descricao).trim(),
        origem: res === 'ganho' ? 'venceu' : 'cotou',
        valor: res === 'ganho' ? (valorLance || null) : (valorProposta || num(it.lanceFinal) || null),
        unidade: it.unidade || '',
        ref: l.numeroEdital || l.numeroPNCP || '',
        orgao: l.orgao || '', licitacaoId: l.id || '',
        ordem,
      })
    }
  }

  for (const a of atas) {
    const ordem = Date.parse(String(a.dataAssinatura || a.salvoEm || '').replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1')) || 0
    for (const it of parseJson(a.itensJson)) {
      if (!it || !String(it.descricao || '').trim()) continue
      guardar({
        descricao: String(it.descricao).trim(),
        origem: 'ata',
        valor: num(it.valorUnitario) || null,
        unidade: it.unidade || '',
        ref: a.numeroAta ? 'Ata ' + a.numeroAta : (a.licitacao || ''),
        orgao: a.orgao || '', ataId: a.id || '',
        ordem,
      })
    }
  }

  return [...porChave.values()]
}

// Vocabulário do histórico — para uma primeira peneira barata pelo OBJETO,
// antes de gastar chamadas buscando os itens no PNCP.
export function vocabularioHistorico(historico) {
  const v = new Set()
  historico.forEach(h => h.tok.slice(0, 3).forEach(t => v.add(t)))
  return v
}

// Para cada item do edital, o item mais parecido do histórico (se passar do limiar)
export function casarComHistorico(itensEdital, historico, limiar = LIMIAR_HISTORICO) {
  if (!historico.length || !itensEdital?.length) return []
  const saida = []
  for (const it of itensEdital) {
    const tok = tokensDe(it.descricao, CABECA)
    if (!tok.length) continue
    let melhor = null, melhorSim = 0
    for (const h of historico) {
      const s = semelhanca(tok, h.tok)
      if (s > melhorSim || (s === melhorSim && s > 0 && PESO_ORIGEM[h.origem] > PESO_ORIGEM[melhor.origem])) {
        melhor = h; melhorSim = s
      }
    }
    if (melhor && melhorSim >= limiar) {
      saida.push({
        numero: it.numero ?? '', descricao: String(it.descricao || '').slice(0, 160),
        quantidade: it.quantidade ?? '', valorRef: num(it.valorUnitarioRef) || null,
        sim: Math.round(melhorSim * 100) / 100,
        hist: {
          descricao: melhor.descricao.slice(0, 160), origem: melhor.origem,
          valor: melhor.valor, ref: melhor.ref, orgao: melhor.orgao,
        },
      })
    }
  }
  return saida
}

// ── 1. Perfil × edital (objeto + itens + catálogo) ───────────────────────────

// Avalia uma oportunidade (já normalizada por pncpComum.normalizar) contra o
// perfil e o histórico. `itens` é opcional: sem eles avalia só pelo objeto.
// Cada item pode trazer `valores` (todos os campos do item do PNCP em texto),
// usado para achar o código CATMAT/CATSER sem depender do nome do campo.
export function avaliarOportunidade({ op, perfil = {}, historico = [], itens = null }) {
  const objetoN = semAcento(op.objeto)
  const chaves = listaDe(perfil.palavrasChave)
  const excluir = listaDe(perfil.palavrasExcluidas).map(semAcento)
  const codigos = [...listaDe(perfil.catmat), ...listaDe(perfil.catser)]

  if (excluir.some(e => e && objetoN.includes(e))) return { excluida: true, pontos: -1, motivos: [] }
  const vMin = num(perfil.valorMinimo), vMax = num(perfil.valorMaximo)
  if (op.valorNum && ((vMin && op.valorNum < vMin) || (vMax && op.valorNum > vMax))) {
    return { excluida: true, foraDaFaixa: true, pontos: -1, motivos: [] }
  }

  const motivos = []
  let pontos = 0

  // Palavras-chave no objeto
  const noObjeto = chaves.filter(c => objetoN.includes(semAcento(c)))
  if (noObjeto.length) {
    pontos += Math.min(noObjeto.length * 2, 6)
    motivos.push({ tipo: 'objeto', texto: noObjeto.join(', ') })
  }

  let itensComPalavra = [], catalogo = [], historicoCasado = []
  if (Array.isArray(itens) && itens.length) {
    // Palavras-chave dentro dos itens — pega edital de objeto genérico
    // ("aquisição de material de consumo") que tem o nosso produto lá dentro
    if (chaves.length) {
      for (const it of itens) {
        const d = semAcento(it.descricao)
        const bateu = chaves.filter(c => d.includes(semAcento(c)))
        if (bateu.length) itensComPalavra.push({ numero: it.numero ?? '', descricao: String(it.descricao || '').slice(0, 160), palavras: bateu })
      }
      if (itensComPalavra.length) {
        pontos += Math.min(itensComPalavra.length, 5)
        const palavras = [...new Set(itensComPalavra.flatMap(i => i.palavras))]
        motivos.push({ tipo: 'itens', texto: `${itensComPalavra.length} item(ns) com ${palavras.join(', ')}` })
      }
    }
    // CATMAT / CATSER
    if (codigos.length) {
      for (const it of itens) {
        const valores = it.valores || Object.values(it).map(v => String(v ?? ''))
        for (const c of codigos) if (valores.includes(c) && !catalogo.includes(c)) catalogo.push(c)
      }
      if (catalogo.length) {
        pontos += catalogo.length * 5
        motivos.push({ tipo: 'catalogo', texto: 'código ' + catalogo.join(', ') })
      }
    }
    // Histórico
    historicoCasado = casarComHistorico(itens, historico)
    if (historicoCasado.length) {
      const fortes = historicoCasado.filter(h => h.hist.origem !== 'cotou').length
      const fracos = historicoCasado.length - fortes
      pontos += Math.min(fortes * 4 + fracos * 2, 12)
      const partes = []
      if (fortes) partes.push(`${fortes} já vendido(s)/em ata`)
      if (fracos) partes.push(`${fracos} já cotado(s)`)
      motivos.push({ tipo: 'historico', texto: partes.join(' · ') })
    }
  } else if (historico.length) {
    // Sem os itens ainda: peneira grosseira do histórico pelo objeto
    const tokObj = tokensDe(op.objeto)
    const sim = historico.reduce((m, h) => Math.max(m, semelhanca(h.tok.slice(0, 4), tokObj)), 0)
    if (sim >= 0.75) {
      pontos += 1
      motivos.push({ tipo: 'historico-objeto', texto: 'objeto parecido com itens que já vendemos' })
    }
  }

  return {
    excluida: false, pontos, motivos,
    itensVerificados: Array.isArray(itens) ? itens.length : null,
    itensComPalavra: itensComPalavra.slice(0, 20),
    catalogo,
    historico: historicoCasado.slice(0, 20),
  }
}

// ── 3. PNCP × plataforma ─────────────────────────────────────────────────────

const chaveOrgao = s => semAcento(s).replace(/[^a-z0-9]+/g, ' ').trim()

// licitacoes: linhas da empresa (qualquer formato com numeroPNCP, fase,
// resultado, motivo, uasg, orgao). Devolve índices leves, que podem ir para o
// navegador sem carregar itens.
export function indicePlataforma(licitacoes = []) {
  const porPNCP = {}, porUasg = {}, porOrgao = {}
  for (const l of licitacoes) {
    const fase = faseInferida(l)
    const n = String(l.numeroPNCP || '').trim()
    if (n) {
      porPNCP[n] = {
        id: l.id || '', fase, resultado: l.resultado || '', motivo: l.motivo || '',
        descartada: fase === 'Descartado' || l.resultado === 'Nao participamos',
      }
    }
    if (fase === 'Excluida') continue
    const disputou = ['Ganhamos', 'Perdemos', 'Desclassificados'].includes(l.resultado)
    const ganhou = l.resultado === 'Ganhamos'
    const somar = (mapa, chave) => {
      if (!chave) return
      const m = mapa[chave] || (mapa[chave] = { total: 0, disputadas: 0, ganhas: 0, descartadas: 0 })
      m.total++
      if (disputou) m.disputadas++
      if (ganhou) m.ganhas++
      if (fase === 'Descartado' || l.resultado === 'Nao participamos') m.descartadas++
    }
    somar(porUasg, String(l.uasg || '').replace(/\D/g, ''))
    somar(porOrgao, chaveOrgao(l.orgao))
  }
  return { porPNCP, porUasg, porOrgao }
}

export function marcarPlataforma(op, indice) {
  if (!indice) return null
  const cad = indice.porPNCP[String(op.numeroPNCP || '').trim()] || null
  const uasg = String(op.uasg || '').replace(/\D/g, '')
  const hist = (uasg && indice.porUasg[uasg]) || indice.porOrgao[chaveOrgao(op.orgao)] || null
  return { cadastrada: cad, orgao: hist, porUasg: !!(uasg && indice.porUasg[uasg]) }
}

// Pontuação final para ordenar: aderência + bônus por órgão onde já vencemos.
export function pontuacaoFinal(av, plat) {
  let p = av?.pontos || 0
  if (plat?.orgao?.ganhas) p += 1
  return p
}

// Candidata a entrar no cruzamento? Algo precisa ter batido.
export const temAderencia = av => !!av && !av.excluida && av.pontos > 0
