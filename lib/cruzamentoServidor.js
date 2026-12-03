// Execução do cruzamento PNCP × empresas no SERVIDOR (cron diário e botão
// "Cruzar agora"). A lógica de comparação fica em lib/cruzamento.js (pura);
// aqui é só buscar no PNCP, ler a planilha, decidir o que vale buscar itens e
// gravar o resultado.
//
// Abas:
//   Oportunidades_Cruzadas — uma linha por (empresa × edital) que teve aderência.
//                            Primeira descoberta vale: não regrava o que já existe.
//   Cruzamento_Execucoes   — log de cada rodada (quando, quantos editais, quantos
//                            itens consultados, diagnóstico). A tela mostra a última.

import { lerAba, garantirAba, adicionarLinhas } from './google'
import { juntarChunk } from './chunkCampo'
import { buscarPNCP, buscarItensCompra } from './pncp'
import { ABA_CRITERIOS, COLS_CRITERIOS } from './perfilBusca'
import { empresaAtiva } from './auth'
import {
  montarHistorico, indicePlataforma, marcarPlataforma, avaliarOportunidade,
  pontuacaoFinal, temAderencia,
} from './cruzamento'

export const ABA_CRUZ = 'Oportunidades_Cruzadas'
export const COLS_CRUZ = ['chave', 'empresaId', 'empresaNome', 'numeroPNCP', 'pontos',
  'motivosJson', 'detalheJson', 'opJson', 'dataLimite', 'encontradaEm', 'origem']
export const ABA_EXEC = 'Cruzamento_Execucoes'
export const COLS_EXEC = ['id', 'inicio', 'fim', 'origem', 'dias', 'empresas', 'publicacoes',
  'itensConsultados', 'itensSemResposta', 'novas', 'diagnostico']

const listaDe = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean)
const parseJson = (t, padrao) => { try { return JSON.parse(t) } catch { return padrao } }

// Data de hoje em Brasília (aaaa-mm-dd) — a Vercel roda em UTC
export const hojeBRT = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)
// "dd/mm/aaaa" → "aaaa-mm-dd"
export const isoDeBR = s => {
  const m = String(s || '').match(/(\d{2})\/(\d{2})\/(\d{4})/)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}
// Ainda dá para mandar proposta? Sem data limite, confia no status do PNCP.
export const aindaAberta = op => {
  const lim = isoDeBR(op.dataLimite)
  return lim ? lim >= hojeBRT() : op.status === 'Aberta'
}

// Célula do Sheets aceita até 50.000 caracteres
const json = (v, max = 45000) => {
  const s = JSON.stringify(v ?? null)
  return s.length > max ? s.slice(0, max) : s
}

// Contexto de UMA empresa: perfil, histórico de itens e índice da plataforma
function contextoEmpresa(empresa, criterios, licitacoes, atas) {
  const id = String(empresa.id).trim()
  const perfil = criterios.find(c => String(c.empresaId || '').trim() === id) || {}
  const lics = licitacoes
    .filter(l => String(l.empresaId || '').trim() === id)
    .map(l => ({ ...l, itens: parseJson(juntarChunk(l, 'itensJson'), []) }))
  const atasEmp = atas.filter(a => String(a.empresaId || '').trim() === id)
  const historico = montarHistorico(lics, atasEmp)
  const indice = indicePlataforma(lics)

  // Estados: os do perfil; sem perfil, os estados onde a empresa já tem licitação
  let ufs = listaDe(perfil.ufs)
  if (!ufs.length) {
    const cont = {}
    lics.forEach(l => { if (l.uf) cont[l.uf] = (cont[l.uf] || 0) + 1 })
    ufs = Object.entries(cont).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([u]) => u)
  }
  if (!ufs.length) ufs = ['RJ']
  const modalidades = listaDe(perfil.modalidades).map(Number).filter(Boolean)

  const temPerfil = !!(listaDe(perfil.palavrasChave).length || listaDe(perfil.catmat).length || listaDe(perfil.catser).length)
  return {
    id, nome: empresa.nome || '', perfil, historico, indice,
    ufs, modalidades: modalidades.length ? modalidades : [6, 8],
    apta: temPerfil || historico.length > 0,
  }
}

// Fila com N chamadas simultâneas
async function emParalelo(lista, n, fn) {
  let i = 0
  const trabalhadores = Array.from({ length: Math.min(n, lista.length) }, async () => {
    while (i < lista.length) { const k = i++; await fn(lista[k], k) }
  })
  await Promise.all(trabalhadores)
}

// Lê a planilha uma vez e monta o contexto de todas as empresas pedidas.
// Exportado para a rota de contexto da tela (histórico + índice da plataforma).
export async function lerContextos(empresaIds = null) {
  await garantirAba(ABA_CRITERIOS, COLS_CRITERIOS)
  const [empresas, criterios, licitacoes, atas] = await Promise.all([
    lerAba('Empresas'), lerAba(ABA_CRITERIOS), lerAba('Licitacoes'), lerAba('Atas'),
  ])
  const alvo = empresas.filter(e => e.id && empresaAtiva(e) &&
    (!empresaIds || empresaIds.includes(String(e.id).trim())))
  return alvo.map(e => contextoEmpresa(e, criterios, licitacoes, atas))
}

/**
 * Roda o cruzamento.
 * @param empresaIds  null = todas as ativas
 * @param dias        janela de publicação no PNCP (1 no cron diário)
 * @param prazoMs     teto de tempo total (a função da Vercel tem 300 s)
 * @param maxItens    teto de editais cujos itens serão consultados
 */
export async function executarCruzamento({ empresaIds = null, dias = 1, prazoMs = 240000, maxItens = 250, origem = 'cron' } = {}) {
  const inicio = Date.now()
  const restante = () => prazoMs - (Date.now() - inicio)
  const diagnostico = []

  await Promise.all([garantirAba(ABA_CRUZ, COLS_CRUZ), garantirAba(ABA_EXEC, COLS_EXEC)])
  const [contextos, jaCruzadas] = await Promise.all([lerContextos(empresaIds), lerAba(ABA_CRUZ)])
  const conhecidas = new Set(jaCruzadas.map(r => r.chave))

  const aptas = contextos.filter(c => c.apta)
  const resumoEmpresas = contextos.filter(c => !c.apta).map(c => ({
    empresa: c.nome, novas: 0, motivo: 'sem perfil (palavras-chave/CATMAT) nem histórico de itens',
  }))

  // ── 1. Publicações: uma consulta por modalidade, com os estados que alguém usa
  const ufsPorMod = new Map()
  for (const c of aptas) for (const m of c.modalidades) {
    if (!ufsPorMod.has(m)) ufsPorMod.set(m, new Set())
    c.ufs.forEach(u => ufsPorMod.get(m).add(u))
  }
  const publicacoes = []   // { op, mod }
  const vistos = new Set()
  const prazoListagem = Math.max(20000, prazoMs * 0.4)
  for (const [mod, ufs] of ufsPorMod) {
    const tempo = Math.min(prazoListagem - (Date.now() - inicio), restante() - 30000)
    if (tempo < 5000) { diagnostico.push(`tempo esgotado antes da modalidade ${mod}`); break }
    const r = await buscarPNCP({ dias, ufs: [...ufs], modalidades: [mod], maxPaginas: 10, prazoMs: tempo, paralelo: 3, modo: 'publicacao' })
    r.diagnostico.filter(d => !/sem resultados/.test(d)).forEach(d => diagnostico.push(d))
    for (const op of r.resultados) {
      if (vistos.has(op.numeroPNCP) || !aindaAberta(op)) continue
      vistos.add(op.numeroPNCP)
      publicacoes.push({ op, mod })
    }
  }

  // ── 2. Peneira por empresa (objeto, exclusões, faixa de valor) e fila de itens
  const candidatas = new Map()   // empresaId -> [{ op, plat }]
  const prioridade = new Map()   // numeroPNCP -> maior prioridade entre as empresas
  for (const c of aptas) {
    const lista = []
    for (const { op, mod } of publicacoes) {
      if (!c.ufs.includes(op.uf) || !c.modalidades.includes(mod)) continue
      if (conhecidas.has(c.id + '|' + op.numeroPNCP)) continue
      const plat = marcarPlataforma(op, c.indice)
      if (plat?.cadastrada) continue            // já está na plataforma: nada a avisar
      const av0 = avaliarOportunidade({ op, perfil: c.perfil, historico: c.historico })
      if (av0.excluida) continue
      lista.push({ op, plat, av0 })
      // Objeto que já bateu vem primeiro; depois os maiores valores
      const p = av0.pontos * 1e12 + (op.valorNum || 0)
      prioridade.set(op.numeroPNCP, Math.max(prioridade.get(op.numeroPNCP) || 0, p))
    }
    candidatas.set(c.id, lista)
  }

  // ── 3. Itens dos editais (compartilhados entre as empresas)
  const fila = [...prioridade.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)
  const itensPorEdital = new Map()
  let semResposta = 0
  const consultar = fila.slice(0, maxItens)
  if (fila.length > maxItens) diagnostico.push(`${fila.length} editais candidatos; itens consultados nos ${maxItens} mais prováveis`)
  await emParalelo(consultar, 4, async num => {
    if (restante() < 15000) return
    const itens = await buscarItensCompra(num).catch(() => null)
    if (itens === null) semResposta++
    else itensPorEdital.set(num, itens)
  })
  if (semResposta) diagnostico.push(`${semResposta} edital(is) sem resposta do PNCP na consulta de itens — avaliados só pelo objeto`)
  const naoConsultados = consultar.filter(n => !itensPorEdital.has(n)).length - semResposta
  if (naoConsultados > 0) diagnostico.push(`tempo esgotado: ${naoConsultados} edital(is) avaliados só pelo objeto`)

  // ── 4. Avaliação final e gravação
  const agora = new Date().toISOString()
  const novas = []
  for (const c of aptas) {
    let n = 0
    for (const { op, plat } of candidatas.get(c.id) || []) {
      const itens = itensPorEdital.has(op.numeroPNCP) ? itensPorEdital.get(op.numeroPNCP) : null
      const av = avaliarOportunidade({ op, perfil: c.perfil, historico: c.historico, itens })
      if (!temAderencia(av)) continue
      n++
      novas.push({
        chave: c.id + '|' + op.numeroPNCP, empresaId: c.id, empresaNome: c.nome,
        numeroPNCP: op.numeroPNCP, pontos: pontuacaoFinal(av, plat),
        motivosJson: json(av.motivos),
        detalheJson: json({
          itensVerificados: av.itensVerificados, itensComPalavra: av.itensComPalavra,
          catalogo: av.catalogo, historico: av.historico,
        }),
        opJson: json(op), dataLimite: op.dataLimite || '', encontradaEm: agora, origem,
      })
    }
    resumoEmpresas.push({
      empresa: c.nome, candidatas: (candidatas.get(c.id) || []).length, novas: n,
      historico: c.historico.length, ufs: c.ufs.join(','),
    })
  }

  const gravacao = await adicionarLinhas(ABA_CRUZ, novas)
  if (!gravacao.ok) diagnostico.push('falha ao gravar: ' + gravacao.erro)

  const exec = {
    id: 'x' + Date.now(), inicio: new Date(inicio).toISOString(), fim: new Date().toISOString(),
    origem, dias, empresas: aptas.length, publicacoes: publicacoes.length,
    itensConsultados: itensPorEdital.size, itensSemResposta: semResposta, novas: novas.length,
    diagnostico: diagnostico.slice(0, 12).join(' | ').slice(0, 2000),
  }
  await adicionarLinhas(ABA_EXEC, [exec]).catch(() => {})

  return { ...exec, porEmpresa: resumoEmpresas, diagnosticoLista: diagnostico.slice(0, 20) }
}

// Linha gravada → objeto para a tela/e-mail
export function linhaParaOportunidade(r) {
  return {
    ...parseJson(r.opJson, {}),
    numeroPNCP: r.numeroPNCP,
    empresaId: r.empresaId,
    pontos: Number(r.pontos) || 0,
    motivos: parseJson(r.motivosJson, []),
    detalhe: parseJson(r.detalheJson, {}),
    encontradaEm: r.encontradaEm,
    origemCruzamento: r.origem,
  }
}

// Última execução (qualquer origem) — a aba é só acrescentada, então é a última linha
export async function ultimaExecucao() {
  await garantirAba(ABA_EXEC, COLS_EXEC)
  const linhas = await lerAba(ABA_EXEC)
  return linhas.length ? linhas[linhas.length - 1] : null
}
