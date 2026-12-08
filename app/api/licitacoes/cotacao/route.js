import { NextResponse } from 'next/server'
import { lerAba, adicionarLinha, atualizarLinha, garantirAba, excluirLinha } from '@/lib/google'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu, empresasVisiveis } from '@/lib/auth'
import { chamarGAS } from '@/lib/gas'
import { novoId } from '@/lib/uuid'
import { COLS_COTACAO, parseItensCotacao, idDoDrive } from '@/lib/cotacao'
import { chunkCampo, juntarChunk } from '@/lib/chunkCampo'

// O pedido sai por esta caixa (precisa estar configurada como remetente "enviar como"
// na conta do Apps Script — se não estiver, o e-mail sai pela conta padrão e a tela avisa)
const REMETENTE_COTACAO = process.env.COTACAO_REMETENTE || 'licitacoes@athoslicita.com'

const SITE = 'https://athos-licita.vercel.app'

export async function GET(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso.' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const licitacaoId = searchParams.get('licitacaoId')
  const empresaId = searchParams.get('empresaId')
  if (!licitacaoId && !empresaId) return NextResponse.json({ sucesso: false, erro: 'Informe a licitação ou a empresa.' })

  try {
    await garantirAba('Cotacoes', COLS_COTACAO)
    // licitacaoId: comportamento original, uma licitação por vez.
    // empresaId (sem licitacaoId): modo em lote usado pelo relatório mensal,
    // que precisa do número de cotação de todas as licitações da empresa de
    // uma vez só, sem uma chamada por licitação.
    const todas = await lerAba('Cotacoes')
    const linhas = licitacaoId
      ? todas.filter(c => c.licitacaoId === licitacaoId)
      : todas.filter(c => c.empresaId === empresaId)
    const cotacoes = linhas.map(c => ({
      id: c.id, licitacaoId: c.licitacaoId, destinatarioEmail: c.destinatarioEmail, status: c.status || 'Pendente',
      itens: parseItensCotacao(juntarChunk(c, 'itensJson')), respostaItens: parseItensCotacao(juntarChunk(c, 'respostaItensJson')),
      numeroCotacaoFornecedor: c.numeroCotacaoFornecedor || '', anexoDriveUrl: c.anexoDriveUrl || '',
      respondidoEm: c.respondidoEm || '', criadoEm: c.criadoEm || '', token: c.token,
      enviadoEm: c.enviadoEm || '', emailStatus: c.emailStatus || '',
    }))
    return NextResponse.json({ sucesso: true, cotacoes })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}

export async function POST(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso.' }, { status: 403 })
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

  try {
    const { licitacaoId, empresaId, numeroEdital, objeto, itens, destinatarioEmail, mensagem,
      editalAnexoUrl, resumoTexto, linkLicitacao, dataSessao, srp, resumoPdf } = await req.json()
    if (!licitacaoId || !empresaId || !destinatarioEmail) {
      return NextResponse.json({ sucesso: false, erro: 'Faltam dados obrigatórios.' })
    }
    if (!Array.isArray(itens) || !itens.length) {
      return NextResponse.json({ sucesso: false, erro: 'Selecione ao menos um item para pedir cotação.' })
    }

    const empresas = empresasVisiveis(usuario, (await lerAba('Empresas')).filter(e => e.id))
    const empresa = empresas.find(e => String(e.id).trim() === String(empresaId).trim())
    if (!empresa) return NextResponse.json({ sucesso: false, erro: 'Sem acesso a esta empresa.' }, { status: 403 })

    await garantirAba('Cotacoes', COLS_COTACAO)
    const id = novoId()
    const token = novoId()

    const camposCotacao = {
      id, licitacaoId, empresaId, empresaNome: empresa.nome,
      numeroEdital: numeroEdital || '', objeto: objeto || '',
      destinatarioEmail, mensagem: mensagem || '',
      editalAnexoUrl: editalAnexoUrl || '', resumoTexto: resumoTexto || '',
      linkLicitacao: linkLicitacao || '', dataSessao: dataSessao || '', srp: srp || '',
      token, status: 'Pendente',
      numeroCotacaoFornecedor: '', anexoDriveId: '', anexoDriveUrl: '',
      respondidoPor: '', respondidoEm: '', criadoEm: new Date().toISOString(),
    }
    try {
      Object.assign(camposCotacao, chunkCampo('itensJson', JSON.stringify(itens)))
      Object.assign(camposCotacao, chunkCampo('respostaItensJson', '[]'))
    } catch (e) {
      return NextResponse.json({ sucesso: false, erro: e.message })
    }
    const r = await adicionarLinha('Cotacoes', camposCotacao)
    if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro })

    const link = `${SITE}/cotacao/${token}`
    let avisoEmail = null
    let emailStatus = 'falhou', enviadoEm = ''

    // Os anexos ficam PRIVADOS no Drive: quem clicava no link do e-mail caía na
    // tela "solicitar acesso" do Google. Antes de enviar, libera para "qualquer
    // pessoa com o link" só os arquivos que pertencem a esta licitação (edital
    // e anexos são documentos públicos do processo). O link do arquivo é longo
    // e não adivinhável; certidões e demais arquivos das empresas não são tocados.
    try {
      const lic = (await lerAba('Licitacoes')).find(l => String(l.id || '').trim() === String(licitacaoId).trim())
      const permitidos = new Set()
      if (lic) {
        if (lic.anexoDriveId) permitidos.add(String(lic.anexoDriveId))
        const dele = idDoDrive(lic.anexoDriveUrl); if (dele) permitidos.add(dele)
        try {
          ;(JSON.parse(lic.anexosJson || '[]') || []).forEach(a => {
            const i = a.id || a.driveFileId || idDoDrive(a.url)
            if (i) permitidos.add(String(i))
          })
        } catch {}
      }
      const pedidos = [editalAnexoUrl, ...((resumoPdf && resumoPdf.anexos) || []).map(a => a.url)]
        .map(idDoDrive).filter(Boolean)
      const ids = [...new Set(pedidos)].filter(i => permitidos.has(i))
      if (ids.length) {
        const lib = await chamarGAS({ action: 'liberarArquivosDrive', ids }, 40)
        if (!lib || lib.ok === false || lib.erro) {
          avisoEmail = 'Atenção: não consegui liberar os anexos no Drive (' + ((lib && lib.erro) || 'sem resposta') +
            '). O fornecedor pode ver o pedido de acesso do Google.'
        } else if (lib.falhas && lib.falhas.length) {
          avisoEmail = `Atenção: ${lib.falhas.length} anexo(s) não puderam ser liberados e podem pedir acesso ao fornecedor.`
        }
      }
    } catch (eLib) {
      avisoEmail = 'Atenção: não consegui liberar os anexos no Drive (' + eLib.message + ').'
    }

    try {
      const html = montarEmailPedido({
        empresa: empresa.nome, numeroEdital, objeto, itens, mensagem, link, editalAnexoUrl,
        linkLicitacao, dataSessao, srp, resumo: resumoPdf || {},
      })
      const nomePdf = `Resumo da licitação ${numeroEdital || ''}`.trim().replace(/[\\/:*?"<>|]/g, '-') + '.pdf'
      const env = await chamarGAS({
        action: 'enviarEmailGenerico', para: destinatarioEmail,
        assunto: `Pedido de cotação — ${numeroEdital || 'licitação'} (${empresa.nome})`,
        htmlBody: html,
        remetente: REMETENTE_COTACAO,
        anexos: [{
          nome: nomePdf,
          html: montarResumoPdfHtml({ empresa: empresa.nome, numeroEdital, objeto, itens, srp, dataSessao, resumo: resumoPdf || {}, linkLicitacao }),
        }],
      }, 60)
      if (!env || env.sucesso === false || env.erro) avisoEmail = (env && env.erro) || 'Não foi possível enviar o e-mail.'
      else {
        emailStatus = 'enviado'; enviadoEm = new Date().toISOString()
        if (env.avisoAnexo) avisoEmail = 'O e-mail foi enviado, mas SEM o PDF do resumo: ' + env.avisoAnexo
        if (env.avisoRemetente) avisoEmail = (avisoEmail ? avisoEmail + ' ' : '') + env.avisoRemetente
      }
    } catch (e) {
      avisoEmail = 'O pedido foi salvo, mas o e-mail não pôde ser enviado: ' + e.message
    }

    // Registra QUANDO o e-mail saiu (ou que não saiu): criadoEm é só a hora em que o
    // pedido foi gravado, e um pedido "pendente" cujo e-mail falhou parecia enviado
    try { await atualizarLinha('Cotacoes', 'id', id, { enviadoEm, emailStatus }) } catch {}

    return NextResponse.json({ sucesso: true, id, token, link, avisoEmail, enviadoEm })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro ao criar pedido: ' + e.message }, { status: 500 })
  }
}

// Atualiza o nº da cotação pelo painel — o fornecedor às vezes passa o número
// por telefone ou e-mail, sem usar o link, e ficava sem onde registrar.
export async function PATCH(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso.' }, { status: 403 })
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

  try {
    const { id, numeroCotacaoFornecedor } = await req.json()
    if (!id) return NextResponse.json({ sucesso: false, erro: 'Informe o pedido de cotação.' })

    await garantirAba('Cotacoes', COLS_COTACAO)
    const r = await atualizarLinha('Cotacoes', 'id', id, {
      numeroCotacaoFornecedor: numeroCotacaoFornecedor || '',
    })
    if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro || 'Pedido não encontrado.' })

    // Confere se entrou mesmo: atualizarLinha só grava colunas que existem no
    // cabeçalho, e uma coluna faltando falharia calada
    const gravado = (await lerAba('Cotacoes')).find(c => String(c.id || '').trim() === String(id).trim())
    if (numeroCotacaoFornecedor && gravado && !String(gravado.numeroCotacaoFornecedor || '').trim()) {
      return NextResponse.json({ sucesso: false, erro: 'O número não entrou na planilha — confira a coluna numeroCotacaoFornecedor na aba Cotacoes.' })
    }
    return NextResponse.json({ sucesso: true })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}

export async function DELETE(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso.' }, { status: 403 })
  if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const id = searchParams.get('id')
  if (!id) return NextResponse.json({ sucesso: false, erro: 'Informe o pedido de cotação.' })

  try {
    const r = await excluirLinha('Cotacoes', 'id', id)
    if (!r.ok) return NextResponse.json({ sucesso: false, erro: r.erro || 'Pedido não encontrado.' })
    return NextResponse.json({ sucesso: true })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}

// Calcula "2 dias antes" de uma data BR "DD/MM/AAAA HH:MM" (ou só a parte da data)
function doisDiasAntes(dataBR) {
  const m = String(dataBR || '').match(/(\d{2})\/(\d{2})\/(\d{4})/)
  if (!m) return ''
  const d = new Date(+m[3], +m[2] - 1, +m[1])
  d.setDate(d.getDate() - 2)
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  return `${dd}/${mm}/${d.getFullYear()}`
}

const esc = t => String(t ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const brl = v => (v === 0 || (v && !isNaN(Number(v))))
  ? Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  : null

// Corpo do e-mail de pedido de cotação. Reproduz o mesmo conteúdo do
// "Resumo (PDF)" da licitação (informações básicas, objeto, qualificação/
// prazos/condições, observações, anexos), acrescenta a tabela de itens com
// valor estimado unitário e total, e termina no botão de enviar a cotação.

// ── Resumo da licitação em PDF (vai ANEXO no e-mail) ──────────────────────
// O corpo do e-mail só trazia o resumo quando a IA já tinha lido o edital; sem
// isso o bloco sumia em silêncio e a empresa recebia um e-mail que prometia um
// "resumo completo" sem ele. O PDF sai SEMPRE, com o que existir, e diz com
// todas as letras quando a leitura do edital ainda não foi feita. O Apps Script
// converte este HTML em PDF (ação enviarEmailGenerico, campo `anexos`).
function montarResumoPdfHtml({ empresa, numeroEdital, objeto, itens, srp, dataSessao, resumo = {}, linkLicitacao }) {
  const LIMITE_ITENS_PDF = 150
  const h = t => `<h2 style="font-size:12px;color:#145653;text-transform:uppercase;letter-spacing:.04em;margin:18px 0 6px;padding-bottom:4px;border-bottom:2px solid #B9A06B">${esc(t)}</h2>`
  const par = t => `<p style="font-size:11.5px;line-height:1.5;margin:0 0 8px">${esc(t)}</p>`

  const basicas = [
    ['Licitação', numeroEdital], ['Órgão', resumo.orgao], ['UASG', resumo.uasg], ['UF', resumo.uf],
    ['Modalidade', resumo.modalidade], ['Portal', resumo.portal], ['Nº PNCP', resumo.numeroPNCP],
    ['Registro de preços (SRP)', srp === 'Sim' ? 'Sim' : 'Não'], ['Valor estimado', resumo.valorEstimado],
    ['Abertura das propostas', resumo.dataAbertura], ['Limite da proposta', resumo.dataLimite],
    ['Sessão de disputa', dataSessao], ['Prazo sugerido para sua proposta', doisDiasAntes(dataSessao)],
  ].filter(x => x[1]).map(x => `<tr><td style="padding:3px 0;font-size:11px;color:#6B7280;width:170px;vertical-align:top">${esc(x[0])}</td><td style="padding:3px 0;font-size:11.5px;font-weight:bold">${esc(x[1])}</td></tr>`).join('')

  const itensResumo = Array.isArray(resumo.itensResumo) ? resumo.itensResumo : []
  const temLeitura = !!(resumo.analiseGeral || itensResumo.length)
  const blocoLeitura = temLeitura
    ? (resumo.analiseGeral ? par(resumo.analiseGeral) : '') + itensResumo.map(it =>
        `<p style="font-size:11px;line-height:1.45;margin:0 0 7px"><strong style="color:#145653;text-transform:uppercase">${esc(it.label)}</strong><br>${esc(it.resposta)}${it.detalhe ? ' — ' + esc(it.detalhe).replace(/\n/g, '<br>') : ''}</p>`).join('')
    : `<p style="font-size:11.5px;line-height:1.5;margin:0 0 8px;color:#92400E;background:#FEF3C7;padding:8px 10px">O resumo de qualificação, prazos e condições ainda não foi elaborado para esta licitação. Consulte o edital completo (links em "Anexos") para essas exigências.</p>`

  const anexos = (Array.isArray(resumo.anexos) ? resumo.anexos : []).filter(a => a && a.url)
  const blocoAnexos = anexos.length
    ? anexos.map(a => `<p style="font-size:11px;margin:0 0 4px">• ${esc(a.nome || 'Anexo')}<br><span style="color:#145653;font-size:10px">${esc(a.url)}</span></p>`).join('')
    : par('Nenhum anexo cadastrado.')

  let total = 0, algum = false
  itens.forEach(it => {
    const unit = Number(it.valorUnitarioRef); const tem = !isNaN(unit) && String(it.valorUnitarioRef ?? '').trim() !== ''
    if (tem) { algum = true; total += unit * (Number(it.quantidade) || 0) }
  })
  const linhas = itens.slice(0, LIMITE_ITENS_PDF).map(it => {
    const unit = Number(it.valorUnitarioRef); const tem = !isNaN(unit) && String(it.valorUnitarioRef ?? '').trim() !== ''
    return `<tr><td style="padding:4px 6px;border-bottom:1px solid #E5E7EB;font-size:10px;text-align:center">${esc(it.numero ?? '')}</td>
      <td style="padding:4px 6px;border-bottom:1px solid #E5E7EB;font-size:10px">${esc(it.descricao || '')}</td>
      <td style="padding:4px 6px;border-bottom:1px solid #E5E7EB;font-size:10px;text-align:center">${esc(it.quantidade || '')}</td>
      <td style="padding:4px 6px;border-bottom:1px solid #E5E7EB;font-size:10px;text-align:center">${esc(it.unidade || '')}</td>
      <td style="padding:4px 6px;border-bottom:1px solid #E5E7EB;font-size:10px;text-align:right">${tem ? brl(unit) : 'Não informado'}</td></tr>`
  }).join('')
  const restante = itens.length - LIMITE_ITENS_PDF

  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="font-family:Arial,Helvetica,sans-serif;color:#2E2D2F;margin:24px">
    <p style="margin:0;font-size:10px;font-weight:bold;color:#B9A06B;letter-spacing:.1em">ATHOS LICITA</p>
    <h1 style="font-size:17px;color:#145653;margin:4px 0 2px">Resumo da licitação ${esc(numeroEdital || '')}</h1>
    <p style="font-size:10.5px;color:#6B7280;margin:0 0 6px">Preparado para ${esc(empresa)} — pedido de cotação</p>
    ${h('Informações básicas')}<table style="border-collapse:collapse;width:100%"><tbody>${basicas}
      ${linkLicitacao ? `<tr><td style="padding:3px 0;font-size:11px;color:#6B7280">Link da licitação</td><td style="padding:3px 0;font-size:10px;color:#145653">${esc(linkLicitacao)}</td></tr>` : ''}</tbody></table>
    ${objeto ? h('Objeto') + par(objeto) : ''}
    ${h('Qualificação, prazos e condições')}${blocoLeitura}
    ${resumo.observacoes ? h('Observações') + par(resumo.observacoes) : ''}
    ${h('Anexos')}${blocoAnexos}
    ${h(`Itens para cotação (${itens.length})`)}
    <table style="border-collapse:collapse;width:100%"><thead><tr style="background:#F3EFE7">
      <th style="padding:5px 6px;font-size:9.5px;text-align:center">Nº</th><th style="padding:5px 6px;font-size:9.5px;text-align:left">DESCRIÇÃO</th>
      <th style="padding:5px 6px;font-size:9.5px">QTD</th><th style="padding:5px 6px;font-size:9.5px">UN</th>
      <th style="padding:5px 6px;font-size:9.5px;text-align:right">VL. UNIT. ESTIMADO</th></tr></thead><tbody>${linhas}</tbody></table>
    ${restante > 0 ? par(`… e mais ${restante} item(ns). A lista completa está no formulário do link de cotação.`) : ''}
    ${algum ? `<p style="font-size:12px;font-weight:bold;color:#145653;text-align:right;margin:8px 0 0">Valor total estimado dos itens: ${brl(total)}</p>` : ''}
  </body></html>`
}

function montarEmailPedido({ empresa, numeroEdital, objeto, itens, mensagem, link, editalAnexoUrl,
  linkLicitacao, dataSessao, srp, resumo = {} }) {

  const h2 = txt => `<h2 style="font-size:13px;font-weight:800;color:#145653;text-transform:uppercase;letter-spacing:.04em;margin:22px 0 8px;padding-bottom:5px;border-bottom:2px solid #B9A06B">${esc(txt)}</h2>`
  const p = (txt, extra = '') => `<p style="font-size:13px;color:#2E2D2F;line-height:1.55;margin:0 0 10px;${extra}">${esc(txt)}</p>`

  const dataProposta = doisDiasAntes(dataSessao)
  const linhaSRP = srp === 'Sim'
    ? 'Trata-se de Sistema de Registro de Preços (SRP).'
    : 'Não se trata de registro de preços.'

  // ── Informações básicas (mesmos campos do resumo em PDF) ──────────────
  const basicas = [
    ['Licitação', numeroEdital], ['Órgão', resumo.orgao], ['UASG', resumo.uasg],
    ['UF', resumo.uf], ['Modalidade', resumo.modalidade], ['Portal', resumo.portal],
    ['Nº PNCP', resumo.numeroPNCP], ['SRP', resumo.srp],
    ['Valor estimado', resumo.valorEstimado],
    ['Abertura', resumo.dataAbertura], ['Limite da proposta', resumo.dataLimite],
    ['Sessão de disputa', dataSessao],
    ['Data para apresentar proposta', dataProposta],
  ].filter(x => x[1])
    .map(x => `<tr>
      <td style="padding:6px 0;font-size:12.5px;color:#6B7280;width:190px;vertical-align:top">${esc(x[0])}</td>
      <td style="padding:6px 0;font-size:12.5px;color:#2E2D2F;font-weight:700">${esc(x[1])}</td>
    </tr>`).join('')

  // ── Qualificação, prazos e condições (o que a IA leu do edital) ───────
  const itensResumo = Array.isArray(resumo.itensResumo) ? resumo.itensResumo : []
  const blocoResumo = (resumo.analiseGeral || itensResumo.length) ? `
    ${h2('Qualificação, prazos e condições')}
    ${resumo.analiseGeral ? p(resumo.analiseGeral, 'font-weight:600') : ''}
    ${itensResumo.map(it => `<p style="font-size:12.5px;color:#2E2D2F;line-height:1.5;margin:0 0 10px">
      <strong style="text-transform:uppercase;display:block;color:#145653">${esc(it.label)}</strong>
      ${esc(it.resposta)}${it.detalhe ? ' — ' + esc(it.detalhe).replace(/\n/g, '<br>') : ''}
    </p>`).join('')}` : ''

  // ── Anexos ────────────────────────────────────────────────────────────
  const anexos = Array.isArray(resumo.anexos) ? resumo.anexos : []
  const listaAnexos = anexos.length ? anexos : (editalAnexoUrl ? [{ nome: 'Edital', url: editalAnexoUrl }] : [])
  const blocoAnexos = listaAnexos.length ? `
    ${h2('Anexos')}
    ${listaAnexos.map(a => `<p style="font-size:13px;margin:0 0 6px">
      <a href="${esc(a.url)}" style="color:#145653;font-weight:700">📎 ${esc(a.nome || 'Anexo')}</a></p>`).join('')}` : ''

  // ── Itens: quantidade, valor estimado unitário e total ────────────────
  // Acima de 50 itens a lista linha a linha vira um e-mail enorme e pesado de
  // rolar — e o fornecedor preenche o preço pelo link, não pelo corpo do
  // e-mail. Nesses casos o e-mail traz só o resumo (quantos itens, valor
  // total estimado) e manda direto pro link; a lista completa, item a item,
  // continua no formulário público. Em licitação pequena, a tabela toda
  // continua aparecendo como sempre.
  const LIMITE_ITENS_TABELA_EMAIL = 50
  const tabelaCompleta = itens.length <= LIMITE_ITENS_TABELA_EMAIL

  let totalEstimado = 0
  let algumEstimado = false
  itens.forEach(it => {
    const qtd = Number(it.quantidade) || 0
    const unit = Number(it.valorUnitarioRef)
    const temUnit = !isNaN(unit) && String(it.valorUnitarioRef ?? '').trim() !== ''
    if (temUnit) { algumEstimado = true; totalEstimado += unit * qtd }
  })

  const linhas = !tabelaCompleta ? '' : itens.map(it => {
    const qtd = Number(it.quantidade) || 0
    const unit = Number(it.valorUnitarioRef)
    const temUnit = !isNaN(unit) && String(it.valorUnitarioRef ?? '').trim() !== ''
    const totalItem = temUnit ? unit * qtd : null
    return `<tr>
      <td style="padding:7px 10px;border-bottom:1px solid #F1F5F9;font-size:12.5px">${esc(it.descricao || '')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #F1F5F9;font-size:12.5px;text-align:center">${esc(it.quantidade || '')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #F1F5F9;font-size:12.5px;text-align:center">${esc(it.unidade || '')}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #F1F5F9;font-size:12.5px;text-align:right">${temUnit ? brl(unit) : 'Não informado'}</td>
      <td style="padding:7px 10px;border-bottom:1px solid #F1F5F9;font-size:12.5px;text-align:right">${totalItem !== null ? brl(totalItem) : '—'}</td>
    </tr>`
  }).join('')

  const rodapeTotal = tabelaCompleta && algumEstimado ? `<tr>
      <td colspan="4" style="padding:9px 10px;font-size:12.5px;font-weight:800;color:#145653;text-align:right">Valor total estimado dos itens</td>
      <td style="padding:9px 10px;font-size:13px;font-weight:800;color:#145653;text-align:right">${brl(totalEstimado)}</td>
    </tr>` : ''

  // Licitação grande: um bloco de resumo no lugar da tabela item a item
  const blocoItensResumido = `<table width="100%" style="border-collapse:collapse;background:#F8FAFC;border-radius:10px;margin-bottom:18px"><tr>
      <td style="padding:16px 18px">
        <p style="margin:0 0 6px;font-size:13.5px;color:#2E2D2F"><strong>${itens.length} itens</strong> aguardando preço — a lista completa, com quantidade e valor estimado de cada um, está no formulário do link abaixo.</p>
        ${algumEstimado ? `<p style="margin:0;font-size:14px;font-weight:800;color:#145653">Valor total estimado: ${brl(totalEstimado)}</p>` : ''}
      </td>
    </tr></table>`

  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F3EFE7;font-family:-apple-system,sans-serif">
  <table width="100%"><tr><td align="center" style="padding:28px 14px">
  <table width="640" style="max-width:640px;width:100%;background:#fff;border-radius:14px;overflow:hidden">
    <tr><td style="background:#145653;padding:22px 26px">
      <p style="margin:0;font-size:11px;font-weight:700;color:#B9A06B;letter-spacing:.1em">ATHOS LICITA</p>
      <p style="margin:6px 0 0;font-size:19px;font-weight:800;color:#fff">Pedido de cotação</p>
    </td></tr>
    <tr><td style="padding:24px 26px">
      <p style="font-size:13.5px;color:#2E2D2F;line-height:1.6;margin:0 0 14px">
        Prezados,<br /><br />
        Identifiquei uma licitação na qual há possibilidade de participação pela <strong>${esc(empresa)}</strong>. ${linhaSRP}
        ${(resumo.analiseGeral || (Array.isArray(resumo.itensResumo) && resumo.itensResumo.length))
          ? 'Abaixo vai o resumo do edital e, ao final, os itens para os quais precisamos do seu melhor preço.'
          : 'Abaixo vão as informações da licitação e, ao final, os itens para os quais precisamos do seu melhor preço.'}
      </p>
      <table width="100%" style="border-collapse:collapse;margin:0 0 14px"><tr><td style="background:#F0F6F5;border:1px solid #B9D3D0;border-radius:8px;padding:11px 14px;font-size:13px;color:#145653">
        📎 <strong>Resumo da licitação em anexo (PDF)</strong> — informações, objeto, exigências e a lista de itens para guardar e consultar.
      </td></tr></table>
      ${mensagem ? `<p style="font-size:13px;color:#2E2D2F;background:#F8FAFC;padding:10px 14px;border-radius:8px;margin:0 0 14px">${esc(mensagem)}</p>` : ''}

      ${h2('Informações básicas')}
      <table width="100%" style="border-collapse:collapse;margin-bottom:4px"><tbody>
        ${basicas}
        ${linkLicitacao ? `<tr><td style="padding:6px 0;font-size:12.5px;color:#6B7280">Link da licitação</td><td style="padding:6px 0;font-size:12.5px"><a href="${esc(linkLicitacao)}" style="color:#145653;font-weight:700">Acessar edital</a></td></tr>` : ''}
      </tbody></table>

      ${objeto ? h2('Objeto') + p(objeto) : ''}
      ${blocoResumo}
      ${resumo.observacoes ? h2('Observações') + p(resumo.observacoes) : ''}
      ${blocoAnexos}

      ${h2('Itens para cotação')}
      ${tabelaCompleta ? `<table width="100%" style="border-collapse:collapse;margin-bottom:18px">
        <thead><tr style="background:#F8FAFC">
          <th style="padding:8px 10px;font-size:10.5px;color:#64748B;text-align:left">DESCRIÇÃO</th>
          <th style="padding:8px 10px;font-size:10.5px;color:#64748B">QTD</th>
          <th style="padding:8px 10px;font-size:10.5px;color:#64748B">UN</th>
          <th style="padding:8px 10px;font-size:10.5px;color:#64748B;text-align:right">VL. UNIT. ESTIMADO</th>
          <th style="padding:8px 10px;font-size:10.5px;color:#64748B;text-align:right">VL. TOTAL ESTIMADO</th>
        </tr></thead>
        <tbody>${linhas}${rodapeTotal}</tbody>
      </table>` : blocoItensResumido}

      <p style="text-align:center;margin:0 0 10px">
        <a href="${esc(link)}" style="display:inline-block;background:#B9A06B;color:#145653;font-weight:800;font-size:15px;padding:13px 28px;border-radius:10px;text-decoration:none">Enviar minha cotação</a>
      </p>
      <p style="font-size:11.5px;color:#9CA3AF;text-align:center;margin:0">Não é preciso criar conta — o link abre direto o formulário de cotação.</p>
      <p style="margin:20px 0 0;font-size:12px;color:#9CA3AF;text-align:center">Athos Licita — Consultoria em Licitações Públicas</p>
    </td></tr>
  </table></td></tr></table></body></html>`
}
