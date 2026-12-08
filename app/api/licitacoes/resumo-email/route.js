import { NextResponse } from 'next/server'
import { lerAba, atualizarLinha } from '@/lib/google'
import { getUsuarioFromReq, podeAcessarMenu } from '@/lib/auth'
import { chamarGAS } from '@/lib/gas'
import { gerarResumoItens } from '@/lib/checklist'
import { analiseQualTecnicaDaLicitacao } from '@/lib/acervoServidor'
import { STATUS_EXIGENCIA, statusFinal, textoQuantitativo, veredito, nomeDocAcervo } from '@/lib/acervo'

const escH = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// Bloco "qualificação técnica x acervo" — este e-mail vai para o cliente
// (a própria empresa), então pode dizer o que atende e o que falta.
function htmlQualTecnica(qt) {
  if (!qt) return ''
  const v = veredito(qt.analise)
  const nomeDoc = nomeDocAcervo(qt.acervo)
  const linhas = qt.analise.exigencias.map(ex => {
    const st = STATUS_EXIGENCIA[statusFinal(ex)] || STATUS_EXIGENCIA.verificar
    const docs = (ex.avaliacao?.documentos || []).map(d => nomeDoc(d.id)).filter(Boolean)
    const q = textoQuantitativo(ex)
    return `<p style="margin:0 0 9px;padding-left:8px;border-left:3px solid ${st.cor};font-size:12.5px;color:#2E2D2F">
      <strong>${escH(ex.descricao)}</strong>${q ? ' — ' + escH(q) : ''}${ex.referencia ? ' [' + escH(ex.referencia) + ']' : ''}<br>
      <span style="color:${st.cor};font-weight:700">${st.ico} ${st.nome}</span>${docs.length ? ' — ' + escH(docs.join('; ')) : ''}
      ${ex.avaliacao?.falta && statusFinal(ex) !== 'atende' ? '<br>Falta: ' + escH(ex.avaliacao.falta) : ''}</p>`
  }).join('')
  const cab = v ? `${v.total} exigência(s): ${[v.atende && v.atende + ' atendida(s)', v.parcial && v.parcial + ' parcialmente', v.nao_atende && v.nao_atende + ' não atendida(s)', v.verificar && v.verificar + ' a verificar'].filter(Boolean).join(', ')}.` : ''
  return `<p style="font-size:13px;margin:0 0 6px;color:#374151;font-weight:700">Qualificação técnica x acervo da empresa</p>
    ${cab ? `<p style="font-size:12.5px;margin:0 0 8px;color:#374151">${cab}</p>` : ''}
    <div style="background:#FFFDF8;border:1px solid #E7E1D5;padding:12px;border-radius:8px;margin:0 0 14px">${linhas}</div>`
}

export async function POST(req) {
  const usuario = await getUsuarioFromReq(req)
  if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
  if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso.' }, { status: 403 })

  const { licitacaoId, destinatarioEmail } = await req.json()
  if (!licitacaoId || !destinatarioEmail) return NextResponse.json({ sucesso: false, erro: 'Faltam dados.' })

  try {
    const lics = await lerAba('Licitacoes')
    const l = lics.find(x => x.id === licitacaoId)
    if (!l) return NextResponse.json({ sucesso: false, erro: 'Licitação não encontrada.' })

    let chkDados = {}
    try { chkDados = JSON.parse(l.checklistJson || '{}') } catch {}
    const resumoItens = gerarResumoItens(chkDados)
    const analiseGeral = chkDados._riscos || ''

    let anexos = []
    try { anexos = JSON.parse(l.anexosJson || '[]') } catch {}
    if (!anexos.length && l.anexoDriveUrl) anexos = [{ nome: 'Edital', url: l.anexoDriveUrl }]

    const qt = await analiseQualTecnicaDaLicitacao(licitacaoId, l.empresaId)
    const html = montarEmailResumo({
      qtHtml: htmlQualTecnica(qt),
      numeroEdital: l.numeroEdital, orgao: l.orgao, uf: l.uf, objeto: l.objeto,
      valor: l.valor, link: l.link, dataSessao: l.dataSessao || l.dataLimite || l.dataAbertura,
      resumoItens, analiseGeral, anexos, observacao: l.observacaoDisputa || '',
    })

    const env = await chamarGAS({
      action: 'enviarEmailGenerico', para: destinatarioEmail,
      // Resumo do edital é conversa com o cliente sobre participar ou não
      responderPara: 'adriano@athoslicita.com',
      assunto: `Resumo da licitação — ${l.numeroEdital || 'edital'}`,
      htmlBody: html,
    })
    if (!env || env.sucesso === false || env.erro) {
      return NextResponse.json({ sucesso: false, erro: (env && env.erro) || 'Não foi possível enviar o e-mail.' })
    }

    // Guarda quando e pra quem foi enviado — pra não perder o rastro depois
    let historico = []
    try { historico = JSON.parse(l.resumoEmailsJson || '[]') } catch {}
    historico.push({ para: destinatarioEmail, enviadoEm: new Date().toISOString(), por: usuario.nome || usuario.email })
    await atualizarLinha('Licitacoes', 'id', licitacaoId, { resumoEmailsJson: JSON.stringify(historico) })

    return NextResponse.json({ sucesso: true, historico })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}

function montarEmailResumo({ qtHtml = '', numeroEdital, orgao, uf, objeto, valor, link, dataSessao, resumoItens, analiseGeral, anexos, observacao }) {
  const itensHtml = resumoItens.map(it => `
    <p style="margin:0 0 10px">
      <strong style="text-transform:uppercase;display:block;font-size:11.5px;color:#145653;letter-spacing:.03em">${it.label}</strong>
      <span style="font-size:12.5px;color:#2E2D2F">${it.resposta}${it.detalhe ? ' — ' + String(it.detalhe).replace(/\n/g, '<br>') : ''}</span>
    </p>`).join('')

  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F3EFE7;font-family:-apple-system,sans-serif">
  <table width="100%"><tr><td align="center" style="padding:28px 14px">
  <table width="560" style="max-width:560px;width:100%;background:#fff;border-radius:14px;overflow:hidden">
    <tr><td style="background:#145653;padding:22px 26px">
      <p style="margin:0;font-size:11px;font-weight:700;color:#B9A06B;letter-spacing:.1em">ATHOS LICITA</p>
      <p style="margin:6px 0 0;font-size:19px;font-weight:800;color:#fff">Resumo da licitação</p>
    </td></tr>
    <tr><td style="padding:24px 26px">
      <table width="100%" style="border-collapse:collapse;margin-bottom:14px">
        <tbody>
          <tr><td style="padding:6px 0;font-size:13px;color:#6B7280;width:170px">Licitação</td><td style="padding:6px 0;font-size:13px;color:#2E2D2F;font-weight:700">${numeroEdital || '—'}</td></tr>
          <tr><td style="padding:6px 0;font-size:13px;color:#6B7280">Órgão</td><td style="padding:6px 0;font-size:13px;color:#2E2D2F">${orgao || '—'}${uf ? '/' + uf : ''}</td></tr>
          ${objeto ? `<tr><td style="padding:6px 0;font-size:13px;color:#6B7280;vertical-align:top">Objeto</td><td style="padding:6px 0;font-size:12.5px;color:#6B7280">${objeto}</td></tr>` : ''}
          ${valor ? `<tr><td style="padding:6px 0;font-size:13px;color:#6B7280">Valor estimado</td><td style="padding:6px 0;font-size:13px;color:#2E2D2F;font-weight:700">${valor}</td></tr>` : ''}
          ${dataSessao ? `<tr><td style="padding:6px 0;font-size:13px;color:#6B7280">Data da sessão</td><td style="padding:6px 0;font-size:13px;color:#2E2D2F;font-weight:700">${dataSessao}</td></tr>` : ''}
          ${link ? `<tr><td style="padding:6px 0;font-size:13px;color:#6B7280">Link da licitação</td><td style="padding:6px 0;font-size:13px"><a href="${link}" style="color:#145653;font-weight:700">Acessar edital</a></td></tr>` : ''}
        </tbody>
      </table>
      ${analiseGeral ? `<p style="font-size:13px;color:#2E2D2F;font-weight:700;margin:0 0 14px;line-height:1.6">${analiseGeral}</p>` : ''}
      ${itensHtml ? `<div style="background:#F8FAFC;padding:14px;border-radius:8px;margin:0 0 14px">${itensHtml}</div>` : ''}
      ${qtHtml}
      ${observacao ? `<p style="font-size:13px;margin:0 0 6px;color:#374151;font-weight:700">Observações</p>
        <p style="font-size:12.5px;color:#2E2D2F;margin:0 0 14px">${observacao}</p>` : ''}
      ${anexos.length ? `<p style="font-size:13px;margin:0 0 6px;color:#374151;font-weight:700">Anexos</p>
        ${anexos.map(a => `<p style="margin:0 0 6px"><a href="${a.url}" style="color:#145653;font-weight:700;font-size:13px">📎 ${a.nome || 'Anexo'}</a></p>`).join('')}` : ''}
      <p style="margin:20px 0 0;font-size:12px;color:#9CA3AF;text-align:center">Consultoria Athos Licita</p>
    </td></tr>
  </table></td></tr></table></body></html>`
}
