import { NextResponse } from 'next/server'
import { lerAba, adicionarLinhas, garantirAba } from '@/lib/google'
import { chamarGAS } from '@/lib/gas'
import {
  ABA_CRUZ, COLS_CRUZ, executarCruzamento, ultimaExecucao, linhaParaOportunidade, isoDeBR, hojeBRT,
} from '@/lib/cruzamentoServidor'
import { empresaAtiva } from '@/lib/auth'
import { certidoesEmAlerta, atasEmAlerta, sessoesAmanha, montarEmailDiario } from '@/lib/alertas'

export const maxDuration = 300 // até 5 min — dá tempo para consultar o PNCP empresa por empresa

const ABA_ENVIADAS = 'Alertas_Oportunidades_Enviadas'
// Caixa que recebe todos os alertas de certidões, atas e sessões.
// Pode ser trocada sem mexer no código pela variável ALERTAS_EMAIL na Vercel.
const DESTINO_FIXO = process.env.ALERTAS_EMAIL || 'licitacoes@athoslicita.com'

// Manda para os USUÁRIOS do sistema que enxergam essa empresa — mesma regra
// de visibilidade de lib/auth.js#empresasVisiveis, mas invertida (empresa -> usuários):
// - perfil admin: recebe alerta de todas as empresas
// - perfil empresa: recebe só da própria empresa (empresa_id)
// - perfil analista: recebe das empresas em empresas_permitidas (vazio = todas)
// Antes disso usava o e-mail cadastrado NA empresa (contato comercial dela,
// não um usuário do sistema) — trocado a pedido do Adriano em 04/09/2026.
function usuariosDaEmpresa(empresaId, usuarios) {
  return usuarios.filter(u => {
    if (!u.email) return false
    if (String(u.ativo ?? 'TRUE').trim().toUpperCase() === 'FALSE') return false
    // Desmarcado na tela de Usuários ("Receber alertas diários"). Vazio = recebe.
    if (String(u.receber_alertas ?? '').trim().toUpperCase() === 'FALSE') return false
    const perfil = String(u.perfil || '').trim().toLowerCase()
    if (['admin', 'adm', 'administrador', 'administradora'].includes(perfil)) return true
    if (perfil === 'empresa') return String(u.empresa_id || '').trim() === empresaId
    if (perfil === 'analista') {
      const permitidas = String(u.empresas_permitidas || '')
        .split(',').map(s => s.trim()).filter(Boolean)
      return !permitidas.length || permitidas.includes(empresaId)
    }
    return false
  })
}

function destinatarios(empresaId, usuarios) {
  const dosUsuarios = usuariosDaEmpresa(empresaId, usuarios)
    .map(u => String(u.email).trim()).filter(e => e.includes('@'))
  return [...new Set([DESTINO_FIXO, ...dosUsuarios])].join(',')
}

// Vercel Cron chama este endpoint às 08h (horário de Brasília) todo dia.
// Protegido por CRON_SECRET — configure essa env var na Vercel para ativar
// a proteção; sem ela, o endpoint responde 500 por segurança.
export async function GET(req) {
  const segredo = process.env.CRON_SECRET
  if (!segredo) {
    return NextResponse.json({ sucesso: false, erro: 'CRON_SECRET não configurado no ambiente.' }, { status: 500 })
  }
  const auth = req.headers.get('authorization')
  if (auth !== `Bearer ${segredo}`) {
    return NextResponse.json({ sucesso: false, erro: 'Não autorizado.' }, { status: 401 })
  }

  const resumo = []
  try {
    const [empresas, documentos, atas, licitacoes, usuarios] = await Promise.all([
      lerAba('Empresas'), lerAba('Documentos'), lerAba('Atas'), lerAba('Licitacoes'), lerAba('Usuarios'),
    ])
    await garantirAba(ABA_ENVIADAS, ['chave', 'empresaId', 'numeroPNCP', 'enviadoEm'])
    const jaEnviadas = new Set((await lerAba(ABA_ENVIADAS)).map(e => e.chave))

    const empresasPorId = Object.fromEntries(empresas.filter(e => e.id).map(e => [String(e.id).trim(), e.nome]))

    // Novas oportunidades vêm do CRUZAMENTO PNCP × empresas, que roda às 07h30
    // (/api/cron/cruzamento-pncp). Se ele não rodou nas últimas 20 h (falhou,
    // ou o agendamento ainda não existe), roda aqui mesmo antes de montar os e-mails.
    let erroCruzamento = null
    try {
      const ult = await ultimaExecucao()
      const recente = ult && (Date.now() - Date.parse(ult.inicio)) < 20 * 3600 * 1000
      if (!recente) await executarCruzamento({ dias: 1, prazoMs: 150000, origem: 'alerta' })
    } catch (e) { erroCruzamento = e.message }
    await garantirAba(ABA_CRUZ, COLS_CRUZ)
    const cruzadas = (await lerAba(ABA_CRUZ)).map(linhaParaOportunidade)
    const jaNaPlataforma = new Set(licitacoes.map(l => String(l.empresaId || '').trim() + '|' + String(l.numeroPNCP || '').trim()))
    const hoje = hojeBRT()
    const doisDias = Date.now() - 2 * 86400000

    const certAlerta = certidoesEmAlerta(documentos, empresasPorId, 7)
    const ataAlerta = atasEmAlerta(atas, 30)
    const sessaoAlerta = sessoesAmanha(licitacoes)

    // Empresa suspensa/inabilitada não gera nem recebe alerta
    for (const empresa of empresas.filter(e => e.id && empresaAtiva(e))) {
      const id = String(empresa.id).trim()
      const certidoes = certAlerta.filter(c => c.empresaId === id)
      const atasVenc = ataAlerta.filter(a => a.empresaId === id)
      const sessoes = sessaoAlerta.filter(s => s.empresaId === id)

      // Oportunidades cruzadas para esta empresa: achadas nos últimos 2 dias,
      // ainda abertas, não avisadas antes e que ninguém cadastrou nesse meio-tempo
      const oportunidades = cruzadas
        .filter(o => o.empresaId === id &&
          Date.parse(o.encontradaEm) >= doisDias &&
          (!isoDeBR(o.dataLimite) || isoDeBR(o.dataLimite) >= hoje) &&
          !jaEnviadas.has(id + '|' + o.numeroPNCP) &&
          !jaNaPlataforma.has(id + '|' + o.numeroPNCP))
        .sort((a, b) => b.pontos - a.pontos)
        .slice(0, 15)
      const erroOportunidades = erroCruzamento

      const html = montarEmailDiario({
        empresaNome: empresa.nome, certidoes, atas: atasVenc, sessoes, oportunidades, erroOportunidades,
      })

      if (html) {
        const para = destinatarios(id, usuarios)
        const env = await chamarGAS({
          action: 'enviarEmailGenerico',
          para,
          assunto: `Alerta diário — ${empresa.nome}`,
          htmlBody: html,
        })
        resumo.push({
          empresa: empresa.nome, enviado: !!(env && env.sucesso),
          para,
          erroEnvio: env && env.sucesso ? undefined : (env?.erro || 'o Apps Script não confirmou o envio'),
          certidoes: certidoes.length, atas: atasVenc.length, sessoes: sessoes.length, oportunidades: oportunidades.length,
        })
        // registra as oportunidades já avisadas, para não repetir amanhã
        // (uma gravação só para todas, em vez de duas chamadas por oportunidade)
        await adicionarLinhas(ABA_ENVIADAS, oportunidades.map(o => ({
          chave: id + '|' + o.numeroPNCP, empresaId: id, numeroPNCP: o.numeroPNCP,
          enviadoEm: new Date().toISOString(),
        })))
      } else {
        resumo.push({ empresa: empresa.nome, enviado: false, motivo: 'nada a alertar hoje' })
      }
    }

    return NextResponse.json({ sucesso: true, resumo })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message, resumoParcial: resumo }, { status: 500 })
  }
}
