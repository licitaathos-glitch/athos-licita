import { NextResponse } from 'next/server'
import { buscarPNCP } from '@/lib/pncp'
import { getUsuarioFromReq, podeAcessarMenu } from '@/lib/auth'

export const maxDuration = 90

export async function POST(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'oportunidades')) return NextResponse.json({ sucesso: false, erro: 'Seu usuário não tem acesso a este módulo.' }, { status: 403 })

  try {
    const { dias, ufs, modalidades, termo, uasg, cnpjOrgao } = await req.json()
    const r = await buscarPNCP({
      dias: [3, 7, 15, 30].includes(Number(dias)) ? Number(dias) : 7,
      ufs: (ufs && ufs.length) ? ufs : ['RJ'],
      modalidades: (modalidades && modalidades.length) ? modalidades : [6, 8],
      termo: termo || '',
      uasg: uasg || '', cnpjOrgao: cnpjOrgao || '',
      // 4 chamadas ao mesmo tempo e teto de 50 s: devolve o que juntou em vez
      // de deixar a Vercel derrubar a função
      paralelo: 4, prazoMs: 50000,
      // Propostas abertas, encerrando de hoje até hoje + dias; até 20 páginas
      // (1.000 editais) por estado × modalidade
      modo: 'proposta', maxPaginas: 20,
    })

    // Nada voltou e houve recusa/silêncio do PNCP: a tela tenta pelo navegador
    // em vez de dizer "nenhuma oportunidade" (que seria falso)
    const falhou = r.houve429 || r.diagnostico.some(d => /sem resposta|HTTP [45]\d\d/.test(d))
    if (!r.resultados.length && falhou) {
      return NextResponse.json({
        sucesso: false,
        limitado: true,
        erro: 'O PNCP não respondeu à consulta feita pelo servidor.',
        diagnostico: r.diagnostico.slice(0, 6),
      })
    }

    return NextResponse.json({
      sucesso: true, via: 'servidor',
      total: r.resultados.length,
      // O filtro do perfil (palavras, itens, histórico) é feito na tela — o corte
      // antigo de 300 jogava fora editais antes de serem avaliados
      oportunidades: r.resultados.slice(0, 4000),
      diagnostico: r.diagnostico.slice(0, 6),
      periodo: r.periodo, parcial: !!r.parcial,
    })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro na busca: ' + e.message }, { status: 500 })
  }
}
