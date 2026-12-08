'use client'
import { useCallback, useEffect, useState } from 'react'
import { enviarAoGAS } from '@/lib/gasClient'
import {
  STATUS_EXIGENCIA, CATEGORIAS_EXIGENCIA, statusFinal, veredito, textoQuantitativo,
  acervoParaIA, ehProvaFormal, nomeDocAcervo, resumoQualTecnicaTexto,
} from '@/lib/acervo'

// Qualificação técnica do edital x acervo da empresa (fase Em análise).
//
// A IA lê o edital e devolve cada exigência de forma específica — parcela de
// maior relevância, quantitativo mínimo, unidade, se admite somatório, item do
// edital — e, para cada uma, se os documentos do acervo atendem. Quem confere
// pode corrigir o resultado de qualquer exigência (o ajuste manual prevalece).

const norm = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

// Garante o formato que a tela espera, seja qual for o que a IA devolveu
function normalizarAnalise(bruta, anterior) {
  const lista = Array.isArray(bruta?.exigencias) ? bruta.exigencias : []
  const ajustesAntigos = new Map((anterior?.exigencias || []).filter(e => e.ajuste).map(e => [norm(e.descricao), e.ajuste]))
  const exigencias = lista.filter(e => e && String(e.descricao || '').trim()).map((e, i) => {
    const av = e.avaliacao || {}
    const status = STATUS_EXIGENCIA[av.status] ? av.status : 'verificar'
    const q = e.quantidadeMinima
    return {
      id: e.id || `E${i + 1}`,
      categoria: CATEGORIAS_EXIGENCIA[e.categoria] ? e.categoria : 'outro',
      descricao: String(e.descricao).trim(),
      parcelaRelevante: !!e.parcelaRelevante,
      quantidadeMinima: q === null || q === undefined || q === '' || isNaN(Number(q)) ? null : Number(q),
      unidade: e.unidade || '',
      percentual: e.percentual || '',
      permiteSomatorio: ['sim', 'nao'].includes(e.permiteSomatorio) ? e.permiteSomatorio : 'nao_informado',
      periodoMinimo: e.periodoMinimo || '',
      referencia: e.referencia || '',
      observacao: e.observacao || '',
      avaliacao: {
        status,
        comprovado: av.comprovado === null || av.comprovado === undefined || isNaN(Number(av.comprovado)) ? null : Number(av.comprovado),
        documentos: (Array.isArray(av.documentos) ? av.documentos : []).filter(d => d && d.id),
        justificativa: av.justificativa || '',
        falta: av.falta || '',
      },
      // Correção manual feita antes de uma nova leitura continua valendo se a
      // exigência tiver a mesma descrição
      ...(ajustesAntigos.has(norm(e.descricao)) ? { ajuste: ajustesAntigos.get(norm(e.descricao)) } : {}),
    }
  })
  return {
    resumo: bruta?.resumo || '',
    alertas: (Array.isArray(bruta?.alertas) ? bruta.alertas : []).filter(Boolean),
    exigencias,
    arquivosLidos: bruta?.arquivosLidos || '',
    analisadoEm: new Date().toISOString(),
    docsNoAcervo: bruta?.docsNoAcervo ?? null,
  }
}

const fmtNum = n => (n === null || n === undefined) ? '' : Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 })

export default function PainelQualificacaoTecnica({ lic, temAnexo, somenteConsulta, onResumo }) {
  const [carregando, setCarregando] = useState(true)
  const [analise, setAnalise] = useState(null)
  const [acervo, setAcervo] = useState([])
  const [analisando, setAnalisando] = useState(false)
  const [aviso, setAviso] = useState('')
  const [aberta, setAberta] = useState(null)
  const [salvando, setSalvando] = useState(false)

  const carregar = useCallback(() => {
    setCarregando(true)
    fetch('/api/licitacoes/qualificacao-tecnica?licitacaoId=' + encodeURIComponent(lic.id))
      .then(r => r.json())
      .then(r => {
        if (r.sucesso) { setAnalise(r.analise); setAcervo(r.acervo || []) }
        else setAviso(r.erro || 'Não foi possível carregar a análise.')
      })
      .catch(() => setAviso('Erro de conexão ao carregar a análise.'))
      .finally(() => setCarregando(false))
  }, [lic.id])
  useEffect(() => { carregar() }, [carregar])

  const nomeDoc = nomeDocAcervo(acervo)
  const provas = acervo.filter(d => ehProvaFormal(d.tipo)).length
  const semServicos = acervo.filter(d => !d.servicos?.length).length

  async function gravar(nova, novaLeitura) {
    setSalvando(true)
    try {
      const r = await fetch('/api/licitacoes/qualificacao-tecnica', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licitacaoId: lic.id, analise: nova, novaLeitura }),
      }).then(x => x.json())
      if (!r.sucesso) { setAviso('⚠️ A análise NÃO foi salva: ' + (r.erro || 'o servidor não confirmou') + '. Tente de novo.'); setSalvando(false); return false }
      // O resumo geral (PDF, e-mail, cotação) recebe só o que o edital exige
      if (onResumo) await onResumo(resumoQualTecnicaTexto(nova, nomeDoc, { comResultado: false }))
    } catch {
      setAviso('⚠️ Falha de conexão ao salvar a análise.'); setSalvando(false); return false
    }
    setSalvando(false)
    return true
  }

  async function analisar() {
    if (!temAnexo) { setAviso('Anexe o PDF do edital em "Editar" antes.'); return }
    setAviso(''); setAnalisando(true)
    try {
      const r = await enviarAoGAS({
        action: 'analisarQualificacaoTecnica',
        licitacaoId: lic.id, empresaId: lic.empresa_id,
        acervo: acervoParaIA(acervo),
      })
      if (!r || !(r.sucesso || r.ok)) {
        const erro = String(r?.erro || '')
        setAviso(/desconhecid|unknown/i.test(erro)
          ? 'Esta análise ainda não está publicada no Apps Script — falta colar o Code.gs novo e implantar.'
          : (erro || 'Não foi possível ler o edital agora. Tente de novo em instantes.'))
      } else {
        const nova = normalizarAnalise({ ...(r.analise || r), arquivosLidos: r.arquivosLidos || r.aviso || '', docsNoAcervo: acervo.length }, analise)
        if (!nova.exigencias.length) {
          setAviso('A IA não encontrou exigências de qualificação técnica no edital lido. Confira se o arquivo anexado é o edital/termo de referência completo.')
        }
        setAnalise(nova)
        const ok = await gravar(nova, true)
        if (ok && nova.exigencias.length) setAviso('✅ Análise salva — o resumo do edital já mostra as exigências técnicas detalhadas.')
      }
    } catch (e) {
      setAviso('Erro: ' + e.message)
    }
    setAnalisando(false)
  }

  async function ajustar(idx, status, nota) {
    const nova = {
      ...analise,
      exigencias: analise.exigencias.map((e, i) => i !== idx ? e : {
        ...e,
        ajuste: status || nota ? { status: status || '', nota: nota || '', em: new Date().toISOString() } : undefined,
      }),
    }
    setAnalise(nova)
    const ok = await gravar(nova, false)
    if (ok) setAviso('✅ Ajuste salvo.')
  }

  const v = veredito(analise)

  return (
    <div className="form-sub">
      <div style={{ border: '1px solid #E7E1D5', borderRadius: 12, padding: 14, background: '#FFFDF8' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <strong style={{ color: '#145653' }}>🏅 Qualificação técnica x acervo da empresa</strong>
            <div style={{ fontSize: 11.5, color: '#6B7280', marginTop: 2 }}>
              {carregando ? 'Carregando acervo...' : (
                <>Acervo de {lic.empresa_nome || 'empresa'}: {acervo.length} documento(s), {provas} atestado(s)/CAT
                  {semServicos > 0 && <span style={{ color: '#B45309' }}> · {semServicos} sem serviços detalhados</span>}
                  {' · '}<a href="/dashboard/acervo" target="_blank" rel="noreferrer">abrir acervo</a></>
              )}
            </div>
          </div>
          {!somenteConsulta && (
            <button className="iBtn iBtn-up" onClick={analisar} disabled={analisando || carregando || !temAnexo || salvando}
              title={temAnexo ? 'Lê o edital, lista cada exigência técnica e compara com o acervo' : 'Anexe o edital na edição da licitação primeiro'}>
              {analisando ? '🤖 Lendo o edital e comparando... (até 90s)' : analise ? '🤖 Analisar de novo' : '🤖 Analisar qualificação técnica'}
            </button>
          )}
        </div>

        {!carregando && acervo.length === 0 && (
          <div className="aviso-box" style={{ background: '#FFFBEB', borderColor: '#FDE68A', color: '#92400E', marginTop: 10, marginBottom: 0 }}>
            Esta empresa ainda não tem documentos no Acervo Técnico. A análise vai listar as exigências do edital, mas não terá com o que comparar.
          </div>
        )}
        {aviso && <p style={{ fontSize: 12, margin: '8px 0 0', color: aviso.startsWith('✅') ? '#166534' : '#B45309' }}>{aviso}</p>}

        {analise && (
          <div style={{ marginTop: 10, borderTop: '1px solid #E7E1D5', paddingTop: 10 }}>
            {v && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
                <span className="pill" style={{ background: STATUS_EXIGENCIA[v.geral].fundo, color: STATUS_EXIGENCIA[v.geral].cor, fontWeight: 700 }}>
                  {STATUS_EXIGENCIA[v.geral].ico} {v.geral === 'atende' ? 'Acervo atende tudo' : v.geral === 'nao_atende' ? 'Há exigência não atendida' : v.geral === 'parcial' ? 'Atende parcialmente' : 'Há pontos a verificar'}
                </span>
                {['atende', 'parcial', 'nao_atende', 'verificar'].filter(k => v[k]).map(k => (
                  <span key={k} className="pill" style={{ background: STATUS_EXIGENCIA[k].fundo, color: STATUS_EXIGENCIA[k].cor }}>{v[k]} {STATUS_EXIGENCIA[k].nome.toLowerCase()}</span>
                ))}
                <span style={{ fontSize: 11, color: '#94A3B8', marginLeft: 'auto' }}>
                  analisado em {new Date(analise.analisadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                  {analise.arquivosLidos ? ` · ${analise.arquivosLidos}` : ''}
                </span>
              </div>
            )}
            {analise.resumo && <p style={{ fontSize: 12.5, color: '#2E2D2F', lineHeight: 1.55, margin: '0 0 8px' }}>{analise.resumo}</p>}

            {analise.exigencias.map((ex, i) => {
              const st = STATUS_EXIGENCIA[statusFinal(ex)] || STATUS_EXIGENCIA.verificar
              const abertaAqui = aberta === i
              const quant = textoQuantitativo(ex)
              return (
                <div key={ex.id + i} style={{ borderLeft: `4px solid ${st.cor}`, background: '#fff', borderRadius: 8, padding: '8px 10px', marginBottom: 6, boxShadow: '0 1px 3px rgba(0,0,0,.05)' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer' }} onClick={() => setAberta(abertaAqui ? null : i)}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 10.5, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '.03em' }}>
                        {CATEGORIAS_EXIGENCIA[ex.categoria]}{ex.parcelaRelevante ? ' · parcela de maior relevância' : ''}{ex.referencia ? ' · ' + ex.referencia : ''}
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#2E2D2F', marginTop: 1 }}>{ex.descricao}</div>
                      <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>
                        {[quant,
                          ex.permiteSomatorio === 'sim' ? 'admite somatório' : ex.permiteSomatorio === 'nao' ? 'NÃO admite somatório' : '',
                          ex.periodoMinimo ? 'período mínimo: ' + ex.periodoMinimo : '',
                          ex.avaliacao.comprovado !== null && ex.quantidadeMinima !== null ? `comprovado: ${fmtNum(ex.avaliacao.comprovado)}${ex.unidade ? ' ' + ex.unidade : ''}` : '',
                        ].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <span className="pill" style={{ background: st.fundo, color: st.cor, flexShrink: 0 }}>
                      {st.ico} {st.nome}{ex.ajuste?.status ? ' (ajustado)' : ''}
                    </span>
                  </div>

                  {abertaAqui && (
                    <div style={{ marginTop: 8, fontSize: 12.5, color: '#374151', lineHeight: 1.5 }}>
                      {ex.avaliacao.documentos.length > 0 && (
                        <div style={{ marginBottom: 6 }}>
                          <strong style={{ fontSize: 11.5, color: '#145653' }}>DOCUMENTOS QUE COMPROVAM</strong>
                          {ex.avaliacao.documentos.map((d, j) => (
                            <div key={j}>📄 {nomeDoc(d.id) || 'documento removido do acervo'}
                              {d.quantidade !== null && d.quantidade !== undefined && d.quantidade !== '' ? ` — ${fmtNum(Number(d.quantidade))}${ex.unidade ? ' ' + ex.unidade : ''}` : ''}
                              {d.trecho ? <span style={{ color: '#6B7280' }}> · “{d.trecho}”</span> : ''}
                            </div>
                          ))}
                        </div>
                      )}
                      {ex.avaliacao.justificativa && <div><strong>Por quê:</strong> {ex.avaliacao.justificativa}</div>}
                      {ex.avaliacao.falta && statusFinal(ex) !== 'atende' && <div style={{ color: '#B91C1C' }}><strong>O que falta:</strong> {ex.avaliacao.falta}</div>}
                      {ex.observacao && <div style={{ color: '#92400E' }}><strong>Atenção:</strong> {ex.observacao}</div>}
                      {ex.ajuste?.nota && <div style={{ color: '#1D4ED8' }}><strong>Nota de quem conferiu:</strong> {ex.ajuste.nota}</div>}

                      {!somenteConsulta && (
                        <AjusteExigencia ex={ex} salvando={salvando} onSalvar={(s, n) => ajustar(i, s, n)} />
                      )}
                    </div>
                  )}
                </div>
              )
            })}

            {analise.alertas?.length > 0 && (
              <div className="aviso-box" style={{ background: '#FFFBEB', borderColor: '#FDE68A', color: '#92400E', marginTop: 8, marginBottom: 0 }}>
                <strong>Pontos de atenção no edital</strong>
                {analise.alertas.map((a, i) => <div key={i}>• {a}</div>)}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function AjusteExigencia({ ex, salvando, onSalvar }) {
  const [status, setStatus] = useState(ex.ajuste?.status || '')
  const [nota, setNota] = useState(ex.ajuste?.nota || '')
  return (
    <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', background: '#F8FAFC', padding: 8, borderRadius: 8 }}>
      <span style={{ fontSize: 11.5, color: '#475569', fontWeight: 600 }}>Conferi e o resultado é:</span>
      <select value={status} onChange={e => setStatus(e.target.value)} style={{ fontSize: 12, padding: '4px 6px' }}>
        <option value="">o da IA ({STATUS_EXIGENCIA[ex.avaliacao.status]?.nome})</option>
        {Object.entries(STATUS_EXIGENCIA).map(([k, s]) => <option key={k} value={k}>{s.nome}</option>)}
      </select>
      <input value={nota} onChange={e => setNota(e.target.value)} placeholder="nota (ex.: usar o atestado X + CAT Y)" style={{ flex: 1, minWidth: 160, fontSize: 12, padding: '4px 8px' }} />
      <button className="iBtn" disabled={salvando} onClick={() => onSalvar(status, nota)}>{salvando ? 'Salvando...' : 'Salvar ajuste'}</button>
    </div>
  )
}
