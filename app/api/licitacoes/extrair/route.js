import { NextResponse } from 'next/server'
import { extrairPorLink } from '@/lib/pncp'
import { chamarGAS } from '@/lib/gas'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu } from '@/lib/auth'
import { ehLinkBLL, lerBLL } from '@/lib/portais/bll'
import { acharNoPncp } from '@/lib/pncpBusca'

export const maxDuration = 60

// O PNCP passou a responder "301 sem Location" para as chamadas que saem da
// Vercel — um redirecionamento sem destino, que não há como seguir. Pela rede
// da Google (Apps Script) a mesma consulta funciona. Então: tenta direto, e se
// falhar, pede ao Apps Script, que já tem a ação extrairDadosPNCP publicada.
// Mesma estratégia que resolveu o download de anexos.
async function viaAppsScript(link) {
  const r = await chamarGAS({ action: 'extrairDadosPNCP', link }, 30)
  if (!r?.sucesso || !r.dados) return { sucesso: false, erro: r?.erro || 'o Apps Script não retornou dados' }

  const d = r.dados
  // O Apps Script devolve os campos com nomes um pouco diferentes da extração
  // direta; aqui eles são alinhados para a tela não precisar saber a origem.
  return {
    sucesso: true,
    via: 'apps-script',
    dados: {
      numeroPNCP: d.numeroPNCP || '',
      numeroEdital: d.numeroEdital || '',
      objeto: d.objeto || '',
      modalidade: d.modalidade || '',
      portal: d.portal || '',
      orgao: d.orgao || '',
      uasg: d.uasg || '',
      uf: d.uf || '',
      valorEstimado: d.valorEstimado || '',
      dataAberturaISO: d.dataAberturaISO || '',
      dataLimiteISO: d.dataLimiteISO || '',
      srp: d.srp || 'Não',
      link: d.linkPortal || link,
      itens: (d.itens || []).map((it, i) => ({
        numero: it.numero ?? it.numeroItem ?? String(i + 1),
        descricao: it.descricao || '',
        quantidade: it.quantidade || '',
        unidade: it.unidade || 'UN',
        valorUnitarioRef: it.valorUnitarioRef ?? '',
        grupo: it.grupo || '',
      })),
    },
  }
}

// ── Licitação de outro portal ────────────────────────────────
// 1) lê a página do portal (hoje: BLL) — dados do processo e datas
// 2) acha a mesma licitação no PNCP (nº do edital + órgão) e devolve o link,
//    para a tela buscar de lá os itens e os arquivos (no portal eles ficam
//    atrás de captcha)
// Sem portal conhecido, usa o nº do edital e o órgão já digitados na tela.
async function outroPortal({ link, numeroEdital, orgao, uf }) {
  const avisos = []
  let dados = null
  if (link && ehLinkBLL(link)) {
    const b = await lerBLL(link, 12000)
    if (b.sucesso) dados = b.dados
    else avisos.push(`Não consegui ler a página da BLL: ${b.erro}.`)
  } else if (link) {
    let host = ''
    try { host = new URL(link).hostname.replace(/^www\./, '') } catch {}
    avisos.push(`O portal ${host || 'deste link'} ainda não é lido automaticamente — procurei no PNCP pelo nº do edital e pelo órgão preenchidos.`)
  }
  const ref = {
    numeroEdital: (dados && dados.numeroEdital) || numeroEdital || '',
    orgao: (dados && dados.orgao) || orgao || '',
    uf: (dados && dados.uf) || uf || '',
  }
  if (!ref.numeroEdital || !ref.orgao) {
    return { sucesso: false, erro: (avisos.join(' ') + ' Preencha o Nº do edital e o Órgão e clique em Extrair de novo: eu procuro a licitação no PNCP.').trim() }
  }

  const achado = await acharNoPncp(ref)
  if (achado.achou) {
    avisos.push(`Achei no PNCP: ${achado.orgao} — nº ${achado.numeroPNCP}${achado.situacao ? ` (${achado.situacao})` : ''}${achado.duvida ? ' — há outro edital parecido, confira' : ''}.`)
  } else {
    avisos.push(`Não achei esta licitação no PNCP (${achado.erro}${achado.candidatos?.length ? ': ' + achado.candidatos.join('; ') : ''}). Itens e arquivos: na ${dados ? dados.portal : 'plataforma'} eles ficam atrás de captcha — inclua pelo "+ Item"/"Importar planilha" e anexe o edital à mão.`)
  }
  return {
    sucesso: true,
    outroPortal: true,
    dados: dados || { numeroEdital: ref.numeroEdital, orgao: ref.orgao, uf: ref.uf, link },
    linkPncp: achado.achou ? achado.link : '',
    numeroPNCP: achado.achou ? achado.numeroPNCP : '',
    ufPncp: achado.uf || '',
    avisos,
  }
}

export async function POST(req) {
  try {
    const usuario = await getUsuarioFromReq(req)
    if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
    if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Seu usuário não tem acesso a este módulo.' }, { status: 403 })
    if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

    const corpo = await req.json()
    const link = String(corpo.link || '').trim()
    // Link de outro portal (BLL...) ou sem link, só com nº do edital + órgão
    const ehPncp = /pncp\.gov\.br/i.test(link) || /\d{14}-\d+-\d+\/\d{4}/.test(link)
    if (!ehPncp) return NextResponse.json(await outroPortal({ link, numeroEdital: corpo.numeroEdital, orgao: corpo.orgao, uf: corpo.uf }))
    if (!link) return NextResponse.json({ sucesso: false, erro: 'Informe o link do PNCP.' })

    const direto = await extrairPorLink(link)
    if (direto.sucesso) return NextResponse.json(direto)

    // Link mal formado não melhora mudando de caminho — devolve o erro direto
    if (/Link não reconhecido/.test(direto.erro || '')) return NextResponse.json(direto)

    try {
      const alternativo = await viaAppsScript(link)
      if (alternativo.sucesso) return NextResponse.json(alternativo)
      return NextResponse.json({
        ...direto,
        erro: `${direto.erro} Tentei também pelo Apps Script e não deu: ${alternativo.erro}.`,
      })
    } catch (e) {
      return NextResponse.json({ ...direto, erro: `${direto.erro} O caminho alternativo também falhou: ${e.message}` })
    }
  } catch (e) {
    // Rede de segurança: nunca deixar o Next devolver a página de erro crua —
    // sempre um JSON, com o erro real, para dar pra diagnosticar pela tela.
    return NextResponse.json({ sucesso: false, erro: 'Erro interno: ' + (e && e.message ? e.message : String(e)) }, { status: 500 })
  }
}
