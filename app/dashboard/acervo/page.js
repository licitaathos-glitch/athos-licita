'use client'
import { useCallback, useEffect, useState } from 'react'
import { useApp } from '@/lib/AppContext'
import { enviarAoGAS, lerBase64 } from '@/lib/gasClient'
import VisualizadorArquivo, { idDoDrive, urlDownload } from '@/components/VisualizadorArquivo'
import { TIPOS_ACERVO, NATUREZAS, nomeTipoAcervo, ehProvaFormal, periodoTexto } from '@/lib/acervo'

const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO']
const brParaISO = v => { const m = String(v || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? m[3] + '-' + m[2] + '-' + m[1] : (String(v || '').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0] }
const isoParaBR = v => { const p = String(v || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : (v || '') }
const fmtNum = n => (n === '' || n === null || n === undefined) ? '—' : Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 })
const fmtMoeda = n => n ? 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : ''

const COR_TIPO = {
  atestado: { background: '#DCFCE7', color: '#166534' },
  cat:      { background: '#DBEAFE', color: '#1D4ED8' },
  contrato: { background: '#EDE9FE', color: '#6D28D9' },
  ata:      { background: '#F3EFE7', color: '#7C6A3E' },
  nf:       { background: '#F1F5F9', color: '#475569' },
  outro:    { background: '#F1F5F9', color: '#475569' },
}

// Leitura do PDF pela IA (Apps Script). Antes do Code.gs com a ação nova ser
// publicado, o Apps Script responde "ação desconhecida" — a mensagem diz isso
// em vez de parecer que a leitura falhou.
async function lerAtestadoComIA(payload) {
  const r = await enviarAoGAS({ action: 'extrairDadosAtestado', ...payload })
  if (r && (r.sucesso || r.ok) && r.dados) return { dados: r.dados }
  const erro = String(r?.erro || '')
  if (/desconhecid|unknown/i.test(erro)) {
    return { erro: 'A leitura automática de atestados ainda não está publicada no Apps Script (falta atualizar o Code.gs). Preencha os campos à mão por enquanto.' }
  }
  return { erro: erro || 'Não foi possível ler o documento agora.' }
}

// Junta o que a IA leu com o que já está no formulário: a IA só preenche o
// que estiver vazio, e os serviços lidos substituem a lista só se ela estiver vazia.
function aplicarLeitura(f, servicos, d) {
  const novo = { ...f }
  const campos = ['numero', 'contratante', 'cnpjContratante', 'uf', 'objeto', 'responsavelTecnico', 'registroConselho', 'numeroCAT', 'valor']
  campos.forEach(c => { if (!String(novo[c] || '').trim() && d[c]) novo[c] = String(d[c]) })
  ;['dataInicio', 'dataFim', 'dataEmissao'].forEach(c => { if (!novo[c] && d[c]) novo[c] = brParaISO(d[c]) })
  if (d.tipo && TIPOS_ACERVO.some(t => t.id === d.tipo) && (!f.id || f.tipo === 'atestado')) novo.tipo = d.tipo
  if (d.natureza && NATUREZAS.some(n => n.id === d.natureza)) novo.natureza = d.natureza
  if (!novo.titulo && d.titulo) novo.titulo = d.titulo
  const lidos = Array.isArray(d.servicos) ? d.servicos.filter(s => String(s?.descricao || '').trim()) : []
  const novosServicos = servicos.length ? servicos : lidos.map(s => ({
    descricao: String(s.descricao).trim(),
    quantidade: s.quantidade === null || s.quantidade === undefined ? '' : s.quantidade,
    unidade: s.unidade || '',
  }))
  return { f: novo, servicos: novosServicos, qtdLidos: lidos.length }
}

export default function AcervoPage() {
  const { usuario, empresaAtual, empresas } = useApp()
  const perfil = String(usuario?.perfil || '').toLowerCase()
  const somenteConsulta = perfil === 'empresa'

  const [acervo, setAcervo] = useState(null)
  const [erro, setErro] = useState('')
  const [busca, setBusca] = useState('')
  const [filtroTipo, setFiltroTipo] = useState('')
  const [aberto, setAberto] = useState(null)
  const [editando, setEditando] = useState(null)
  const [verArquivo, setVerArquivo] = useState(null)
  const [importando, setImportando] = useState(null)

  const carregar = useCallback(() => {
    fetch('/api/acervo').then(r => r.json())
      .then(r => { r.sucesso ? setAcervo(r.acervo) : setErro(r.erro || 'Erro ao carregar.') })
      .catch(() => setErro('Erro de conexão.'))
  }, [])
  useEffect(() => { carregar() }, [carregar])

  if (erro) return <div style={{ padding: 40, textAlign: 'center', color: '#DC2626' }}>{erro}</div>
  if (!acervo) return <div style={{ padding: 40, textAlign: 'center', color: '#64748B' }}>Carregando...</div>

  const empresaSel = empresaAtual !== 'todas' ? String(empresaAtual) : null
  const empresaNome = empresaSel ? (empresas.find(e => String(e.id) === empresaSel)?.nome || '') : 'Todas as empresas'
  const base = empresaSel ? acervo.filter(a => a.empresa_id === empresaSel) : acervo

  const lista = base.filter(a => {
    if (filtroTipo === 'prova' && !ehProvaFormal(a.tipo)) return false
    if (filtroTipo === 'apoio' && ehProvaFormal(a.tipo)) return false
    if (filtroTipo === 'sem' && a.servicos.length) return false
    const q = busca.trim().toLowerCase()
    if (q && ![a.titulo, a.contratante, a.objeto, a.numero, a.responsavelTecnico, nomeTipoAcervo(a.tipo),
      ...a.servicos.map(s => s.descricao)].join(' ').toLowerCase().includes(q)) return false
    return true
  })

  const provas = base.filter(a => ehProvaFormal(a.tipo)).length
  const semServicos = base.filter(a => !a.servicos.length).length

  async function excluir(a) {
    if (!confirm(`Excluir "${a.titulo || a.contratante || nomeTipoAcervo(a.tipo)}" do acervo? O arquivo no Drive e o registro de origem (se houver) não são apagados.`)) return
    const r = await fetch('/api/acervo', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id }) }).then(x => x.json())
    if (r.sucesso) carregar(); else alert(r.erro || 'Erro ao excluir.')
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="sec-title">Acervo Técnico</h2>
          <p className="sec-sub">{empresaNome} · atestados, CATs, contratos e atas com serviços e quantitativos{somenteConsulta ? ' · modo consulta' : ''}</p>
        </div>
        {!somenteConsulta && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn-ghost" onClick={() => setImportando({ empresaId: empresaSel })}>⇪ Importar do que já está cadastrado</button>
            {empresaSel && <button className="btn-primary" style={{ marginTop: 0 }} onClick={() => setEditando({})}>+ Incluir documento</button>}
          </div>
        )}
      </div>

      <div className="kpi-grid kpi-4">
        <div className="kpi"><div className="kpi-val kv-navy">{base.length}</div><div className="kpi-label">Documentos no acervo</div></div>
        <div className="kpi"><div className="kpi-val kv-green">{provas}</div><div className="kpi-label">Atestados e CATs</div></div>
        <div className="kpi"><div className="kpi-val kv-navy">{base.length - provas}</div><div className="kpi-label">Contratos, atas e outros</div></div>
        <div className="kpi"><div className="kpi-val kv-amber">{semServicos}</div><div className="kpi-label">Sem serviços detalhados</div></div>
      </div>

      {!empresaSel && !somenteConsulta && (
        <div className="aviso-box">Selecione uma empresa no menu lateral para incluir documentos. Cada documento pertence a uma empresa e só é usado nas licitações dela.</div>
      )}
      {semServicos > 0 && (
        <div className="aviso-box" style={{ background: '#FFFBEB', borderColor: '#FDE68A', color: '#92400E' }}>
          {semServicos} documento(s) sem a lista de serviços e quantitativos. Sem ela a comparação com o edital fica incompleta —
          abra o documento e use <strong>🤖 Ler com IA</strong> ou preencha à mão.
        </div>
      )}

      <div className="filtro-bar">
        <input className="busca-input" placeholder="Buscar por contratante, serviço, objeto, responsável técnico..." value={busca} onChange={e => setBusca(e.target.value)} />
        {[['', 'Todos'], ['prova', 'Atestados e CATs'], ['apoio', 'Contratos e atas'], ['sem', 'Sem serviços']].map(([k, l]) => (
          <button key={k} className={'filtro-btn' + (filtroTipo === k ? ' active' : '')} onClick={() => setFiltroTipo(k)}>{l}</button>
        ))}
      </div>

      {lista.length === 0 && (
        <div style={{ color: '#94A3B8', fontSize: 13 }}>
          {base.length ? 'Nenhum documento com esse filtro.' : 'Nenhum documento no acervo ainda. Use "Importar do que já está cadastrado" para trazer os contratos e atestados que você já subiu.'}
        </div>
      )}

      {lista.map(a => {
        const abertoAqui = aberto === a.id
        const temArquivo = !!(a.arquivoUrl || a.driveFileId)
        return (
          <div key={a.id}>
            <div className="emp-card" style={{ cursor: 'pointer', alignItems: 'flex-start' }} onClick={() => setAberto(abertoAqui ? null : a.id)}>
              <span style={{ fontSize: 11, width: 12, marginTop: 3 }}>{abertoAqui ? '▾' : '▸'}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="pill" style={COR_TIPO[a.tipo] || COR_TIPO.outro}>{nomeTipoAcervo(a.tipo).split(' — ')[0]}</span>
                  {a.natureza === 'profissional' && <span className="pill pill-blue">Profissional</span>}
                  <span style={{ fontWeight: 700, color: '#145653' }}>{a.contratante || a.titulo || 'Sem contratante'}</span>
                  {a.uf && <span style={{ fontSize: 12, color: '#64748B' }}>/{a.uf}</span>}
                </div>
                <div style={{ fontSize: 12, color: '#475569', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {a.objeto || a.titulo || '—'}
                </div>
                <div style={{ fontSize: 11, color: '#94A3B8', marginTop: 2 }}>
                  {[!empresaSel && a.empresa_nome, periodoTexto(a), a.servicos.length ? `${a.servicos.length} serviço(s)` : 'sem serviços detalhados',
                    a.responsavelTecnico && 'RT: ' + a.responsavelTecnico, a.origem === 'atas' ? 'importado de Atas e Contratos' : a.origem === 'certidoes' ? 'importado de Certidões' : '']
                    .filter(Boolean).join(' · ')}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }} onClick={ev => ev.stopPropagation()}>
                {temArquivo ? (
                  <>
                    <button className="iBtn" title="Ver o PDF" onClick={() => setVerArquivo({ url: a.arquivoUrl, driveId: a.driveFileId || idDoDrive(a.arquivoUrl), nome: a.titulo || nomeTipoAcervo(a.tipo) })}>📄 Ver</button>
                    <a className="iBtn iBtn-up" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }} title="Baixar o PDF" href={urlDownload(a.arquivoUrl, a.driveFileId || idDoDrive(a.arquivoUrl))} target="_blank" rel="noreferrer">⬇ Baixar</a>
                  </>
                ) : (
                  <span title={somenteConsulta ? 'Este documento não tem PDF guardado' : 'Sem PDF guardado — clique em ✏️ e anexe o arquivo'}
                    style={{ fontSize: 11, color: '#B45309', alignSelf: 'center', whiteSpace: 'nowrap' }}>sem PDF</span>
                )}
                {!somenteConsulta && <button className="iBtn" onClick={() => setEditando(a)}>✏️</button>}
                {!somenteConsulta && <button className="iBtn iBtn-del" onClick={() => excluir(a)}>🗑</button>}
              </div>
            </div>

            {abertoAqui && (
              <div style={{ background: '#fff', borderRadius: 12, padding: '12px 18px', margin: '-4px 0 12px 26px', boxShadow: '0 1px 4px rgba(0,0,0,.05)' }}>
                <div className="form-grid" style={{ fontSize: 12.5, marginBottom: 10 }}>
                  {[['Tipo', nomeTipoAcervo(a.tipo)], ['Nº', a.numero], ['CNPJ do contratante', a.cnpjContratante], ['Período', periodoTexto(a)],
                    ['Valor', fmtMoeda(a.valor)], ['Responsável técnico', a.responsavelTecnico], ['Registro no conselho', a.registroConselho], ['Nº da CAT', a.numeroCAT]]
                    .filter(x => x[1]).map(([k, v]) => (
                      <div key={k}><div className="mini-lbl">{k.toUpperCase()}</div><div style={{ color: '#2E2D2F' }}>{v}</div></div>
                    ))}
                </div>
                {a.objeto && <p style={{ fontSize: 12.5, margin: '0 0 10px', color: '#374151' }}><strong>Objeto:</strong> {a.objeto}</p>}
                {a.servicos.length > 0 ? (
                  <table className="itens-tbl" style={{ width: '100%', fontSize: 12 }}>
                    <thead><tr><th style={{ textAlign: 'left' }}>Serviço / item executado</th><th style={{ width: 110, textAlign: 'right' }}>Quantidade</th><th style={{ width: 70 }}>Unid.</th></tr></thead>
                    <tbody>
                      {a.servicos.map((s, i) => (
                        <tr key={i}><td>{s.descricao}</td><td style={{ textAlign: 'right' }}>{fmtNum(s.quantidade)}</td><td>{s.unidade}</td></tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div style={{ fontSize: 12, color: '#B45309' }}>Sem serviços detalhados. {temArquivo ? 'Edite e use "🤖 Ler com IA" para extrair do PDF.' : 'Edite e preencha os serviços com as quantidades.'}</div>
                )}
                {a.observacoes && <p className="dica-menus" style={{ marginTop: 8 }}>{a.observacoes}</p>}
                {!temArquivo && (
                  <p style={{ fontSize: 12, color: '#B45309', margin: '8px 0 0' }}>
                    Este documento não tem PDF guardado{a.origem === 'atas' ? ' (nem a ata/contrato de origem, em Atas e Contratos)' : ''}.
                    {!somenteConsulta && ' Clique em ✏️ e anexe o arquivo para poder baixar.'}
                  </p>
                )}
              </div>
            )}
          </div>
        )
      })}

      {verArquivo && <VisualizadorArquivo {...verArquivo} onFechar={() => setVerArquivo(null)} />}
      {editando && (
        <ModalDocumento doc={editando} empresaId={editando.empresa_id || empresaSel} empresaNome={editando.empresa_nome || empresaNome}
          onFechar={() => setEditando(null)} onSalvo={() => { setEditando(null); carregar() }} />
      )}
      {importando && (
        <ModalImportar empresaId={importando.empresaId} empresaNome={empresaNome}
          onFechar={() => setImportando(null)} onConcluido={() => { setImportando(null); carregar() }} />
      )}
    </div>
  )
}

function ModalImportar({ empresaId, empresaNome, onFechar, onConcluido }) {
  const [incluirAtas, setIncluirAtas] = useState(false)
  const [previa, setPrevia] = useState(null)
  const [rodando, setRodando] = useState(false)
  const [erro, setErro] = useState('')
  const [feito, setFeito] = useState(null)

  const chamar = useCallback(async simular => {
    setRodando(true); setErro('')
    try {
      const r = await fetch('/api/acervo/importar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ empresaId: empresaId || undefined, incluirAtas, simular }),
      }).then(x => x.json())
      if (!r.sucesso) setErro(r.erro || 'Erro.')
      else if (simular) setPrevia(r)
      else setFeito(r)
    } catch { setErro('Erro de conexão.') }
    setRodando(false)
  }, [empresaId, incluirAtas])

  useEffect(() => { chamar(true) }, [chamar])

  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget) onFechar() }}>
      <div className="modal">
        <div className="modal-hdr">
          <div>
            <div className="modal-hdr-sub">ACERVO TÉCNICO</div>
            <div className="modal-hdr-title">Importar do que já está cadastrado</div>
          </div>
          <button className="modal-x" onClick={onFechar}>×</button>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 13, color: '#374151', marginTop: 0 }}>
            Traz para o acervo de <strong>{empresaId ? empresaNome : 'cada empresa'}</strong> os <strong>contratos</strong> cadastrados em
            Atas e Contratos (com os itens e quantidades já lidos dos PDFs) e os <strong>atestados</strong> que estavam em Certidões.
            Cada documento vai para a empresa a que já pertence. Nada é apagado na origem e rodar de novo não duplica.
          </p>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, cursor: 'pointer', margin: '10px 0' }}>
            <input type="checkbox" checked={incluirAtas} onChange={e => setIncluirAtas(e.target.checked)} disabled={!!feito} style={{ marginTop: 3 }} />
            <span>Incluir também as <strong>atas de registro de preços</strong>
              <span style={{ display: 'block', fontSize: 11.5, color: '#64748B' }}>Ata não é atestado, mas mostra o que a empresa já forneceu e serve de apoio para pedir um atestado ao órgão.</span>
            </span>
          </label>

          {rodando && <div style={{ fontSize: 13, color: '#64748B' }}>Conferindo...</div>}
          {!rodando && !feito && previa && (
            previa.resumo.length ? (
              <table className="itens-tbl" style={{ width: '100%', fontSize: 12.5 }}>
                <thead><tr><th style={{ textAlign: 'left' }}>Empresa</th><th>Contratos</th><th>Atas</th><th>Atestados</th><th>Já no acervo</th></tr></thead>
                <tbody>
                  {previa.resumo.map(r => (
                    <tr key={r.empresa}><td>{r.empresa}</td><td style={{ textAlign: 'center' }}>{r.contratos}</td><td style={{ textAlign: 'center' }}>{r.atas}</td><td style={{ textAlign: 'center' }}>{r.atestados}</td><td style={{ textAlign: 'center', color: '#94A3B8' }}>{r.jaExistiam}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : <div style={{ fontSize: 13, color: '#94A3B8' }}>Não encontrei contratos{incluirAtas ? ', atas' : ''} nem atestados para importar.</div>
          )}
          {feito && (
            <div className="ia-box">
              <div className="ia-box-hdr">✅ {feito.importados} documento(s) importado(s)</div>
              <div style={{ fontSize: 12.5, color: '#166534' }}>
                Os atestados vindos de Certidões chegam só com o PDF: abra cada um e use <strong>🤖 Ler com IA</strong> para preencher contratante, período e serviços.
              </div>
            </div>
          )}
          {erro && <div className="l-err" style={{ marginTop: 12 }}>{erro}</div>}
        </div>
        <div className="modal-foot">
          {feito ? (
            <button className="btn-primary" style={{ marginTop: 0 }} onClick={onConcluido}>Fechar</button>
          ) : (
            <>
              <button className="btn-ghost" onClick={onFechar}>Cancelar</button>
              <button className="btn-primary" style={{ marginTop: 0 }} disabled={rodando || !previa?.novos} onClick={() => chamar(false)}>
                {rodando ? 'Importando...' : `Importar ${previa?.novos || 0} documento(s)`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function ModalDocumento({ doc, empresaId, empresaNome, onFechar, onSalvo }) {
  const ed = !!doc.id
  const [f, setF] = useState({
    id: doc.id || '',
    tipo: doc.tipo || 'atestado', natureza: doc.natureza || 'operacional',
    titulo: doc.titulo || '', numero: doc.numero || '', contratante: doc.contratante || '',
    cnpjContratante: doc.cnpjContratante || '', uf: doc.uf || '', objeto: doc.objeto || '',
    dataInicio: brParaISO(doc.dataInicio), dataFim: brParaISO(doc.dataFim), dataEmissao: brParaISO(doc.dataEmissao),
    valor: doc.valor || '', responsavelTecnico: doc.responsavelTecnico || '', registroConselho: doc.registroConselho || '',
    numeroCAT: doc.numeroCAT || '', arquivoUrl: doc.arquivoUrl || '', arquivoNome: doc.arquivoNome || '',
    driveFileId: doc.driveFileId || '', observacoes: doc.observacoes || '',
    origem: doc.origem || '', origemId: doc.origemId || '',
  })
  const [servicos, setServicos] = useState(doc.servicos?.length ? doc.servicos.map(s => ({ ...s })) : [])
  const [lendo, setLendo] = useState(false)
  const [aviso, setAviso] = useState('')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [colar, setColar] = useState(null)

  const set = (k, v) => setF(o => ({ ...o, [k]: v }))
  const setServ = (i, k, v) => setServicos(a => a.map((s, j) => j === i ? { ...s, [k]: v } : s))
  const temArquivo = !!(f.arquivoUrl || f.driveFileId)

  function receberLeitura(dados) {
    const r = aplicarLeitura(f, servicos, dados)
    setF(r.f); setServicos(r.servicos)
    setAviso(`🤖 Leitura concluída: ${r.qtdLidos} serviço(s) encontrado(s)${servicos.length && r.qtdLidos ? ' (a lista que já existia foi mantida)' : ''}. Confira antes de salvar.`)
  }

  async function onPdf(e) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 25 * 1024 * 1024) { setErro('Arquivo muito grande (máx. 25 MB).'); return }
    setErro(''); setAviso(''); setLendo(true)
    try {
      const base64 = await lerBase64(file)
      const mimeType = file.type || 'application/pdf'
      // Guarda no Drive (pasta da empresa) e lê com a IA em paralelo
      const [up, leitura] = await Promise.all([
        enviarAoGAS({ action: 'uploadAnexoEdital', base64, mimeType, nomeArquivo: file.name, empresaNome: empresaNome || '' }).catch(ex => ({ erro: ex.message })),
        lerAtestadoComIA({ base64, mimeType }).catch(ex => ({ erro: ex.message })),
      ])
      if ((up.ok || up.sucesso) && up.driveFileUrl) {
        setF(o => ({ ...o, arquivoUrl: up.driveFileUrl, driveFileId: up.driveFileId || '', arquivoNome: file.name }))
      } else {
        setErro('Não consegui guardar o PDF no Drive' + (up.erro ? ': ' + up.erro : '') + '. Tente anexar de novo.')
      }
      if (leitura.dados) receberLeitura(leitura.dados)
      else setAviso('⚠️ ' + leitura.erro)
    } catch (ex) {
      setErro(ex.message || 'Erro ao enviar o PDF.')
    }
    setLendo(false)
  }

  async function lerArquivoExistente() {
    setErro(''); setAviso(''); setLendo(true)
    try {
      const leitura = await lerAtestadoComIA({ driveFileId: f.driveFileId || idDoDrive(f.arquivoUrl), driveFileUrl: f.arquivoUrl })
      if (leitura.dados) receberLeitura(leitura.dados)
      else setAviso('⚠️ ' + leitura.erro)
    } catch (ex) { setErro(ex.message) }
    setLendo(false)
  }

  // "Colar lista": uma linha por serviço, quantidade e unidade no fim
  // (ex.: "Manutenção predial preventiva  5.200  m²"), como vem de um PDF copiado
  function aplicarColagem() {
    const linhas = String(colar || '').split('\n').map(l => l.trim()).filter(Boolean)
    const novos = linhas.map(l => {
      const m = l.match(/^(.*?)[\s;|\t]+([\d.,]+)\s*([A-Za-zÀ-ú²³/%.]{0,12})\s*$/)
      if (!m) return { descricao: l, quantidade: '', unidade: '' }
      const q = Number(m[2].replace(/\./g, '').replace(',', '.'))
      return { descricao: m[1].trim(), quantidade: isNaN(q) ? '' : q, unidade: m[3] || '' }
    })
    setServicos(a => [...a, ...novos]); setColar(null)
  }

  async function salvar() {
    setErro(''); setSalvando(true)
    try {
      const r = await fetch('/api/acervo', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...f, empresa_id: empresaId,
          dataInicio: isoParaBR(f.dataInicio), dataFim: isoParaBR(f.dataFim), dataEmissao: isoParaBR(f.dataEmissao),
          servicos,
        }),
      }).then(x => x.json())
      if (r.sucesso) onSalvo(); else setErro(r.erro || 'Erro ao salvar.')
    } catch { setErro('Erro de conexão.') }
    setSalvando(false)
  }

  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget) onFechar() }}>
      <div className="modal modal-lg">
        <div className="modal-hdr">
          <div>
            <div className="modal-hdr-sub">ACERVO TÉCNICO · {empresaNome}</div>
            <div className="modal-hdr-title">{ed ? 'Editar documento' : 'Incluir documento'}</div>
          </div>
          <button className="modal-x" onClick={onFechar}>×</button>
        </div>
        <div className="modal-body">
          <label className={'uz' + (lendo ? ' uploading' : temArquivo ? ' success' : '')}>
            <input type="file" accept=".pdf,image/*" onChange={onPdf} disabled={lendo} style={{ display: 'none' }} />
            {lendo ? <div>🤖 Lendo o documento com a IA... (pode levar até 60s)</div>
              : temArquivo ? <div>✅ {f.arquivoNome || 'Arquivo anexado'}<div style={{ fontSize: 12, marginTop: 4 }}>clique para trocar o PDF</div></div>
                : <div>🤖 Envie o PDF do atestado, CAT ou contrato<div style={{ fontSize: 12, color: '#94A3B8', marginTop: 4 }}>a IA preenche contratante, período e a lista de serviços com quantidades · até 25 MB</div></div>}
          </label>
          {temArquivo && !lendo && (
            <div style={{ marginTop: -8, marginBottom: 12, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <a className="iBtn iBtn-up" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }} href={urlDownload(f.arquivoUrl, f.driveFileId || idDoDrive(f.arquivoUrl))} target="_blank" rel="noreferrer">⬇ Baixar o PDF</a>
              <button className="iBtn" onClick={lerArquivoExistente}>🤖 Ler com IA o PDF já anexado</button>
            </div>
          )}
          {aviso && <div className="aviso-box">{aviso}</div>}

          <div className="form-grid">
            <div><label className="mini-lbl">TIPO *</label>
              <select value={f.tipo} onChange={e => set('tipo', e.target.value)}>
                {TIPOS_ACERVO.map(t => <option key={t.id} value={t.id}>{t.nome}</option>)}
              </select></div>
            <div><label className="mini-lbl">COMPROVA</label>
              <select value={f.natureza} onChange={e => set('natureza', e.target.value)}>
                {NATUREZAS.map(n => <option key={n.id} value={n.id}>{n.nome}</option>)}
              </select></div>
            <div><label className="mini-lbl">Nº DO DOCUMENTO / CONTRATO</label><input value={f.numero} onChange={e => set('numero', e.target.value)} /></div>
            <div><label className="mini-lbl">CONTRATANTE (QUEM EMITIU) *</label><input value={f.contratante} onChange={e => set('contratante', e.target.value)} placeholder="Universidade Federal..." /></div>
            <div><label className="mini-lbl">CNPJ DO CONTRATANTE</label><input value={f.cnpjContratante} onChange={e => set('cnpjContratante', e.target.value)} /></div>
            <div><label className="mini-lbl">UF</label>
              <select value={f.uf} onChange={e => set('uf', e.target.value)}>
                <option value="">—</option>{UFS.map(u => <option key={u}>{u}</option>)}
              </select></div>
            <div><label className="mini-lbl">INÍCIO DA EXECUÇÃO</label><input type="date" value={f.dataInicio} onChange={e => set('dataInicio', e.target.value)} /></div>
            <div><label className="mini-lbl">FIM DA EXECUÇÃO</label><input type="date" value={f.dataFim} onChange={e => set('dataFim', e.target.value)} /></div>
            <div><label className="mini-lbl">DATA DE EMISSÃO</label><input type="date" value={f.dataEmissao} onChange={e => set('dataEmissao', e.target.value)} /></div>
            <div><label className="mini-lbl">VALOR (R$)</label><input value={f.valor} onChange={e => set('valor', e.target.value)} placeholder="opcional" /></div>
            <div><label className="mini-lbl">RESPONSÁVEL TÉCNICO</label><input value={f.responsavelTecnico} onChange={e => set('responsavelTecnico', e.target.value)} /></div>
            <div><label className="mini-lbl">REGISTRO NO CONSELHO</label><input value={f.registroConselho} onChange={e => set('registroConselho', e.target.value)} placeholder="CREA-RJ 123456/D" /></div>
            <div><label className="mini-lbl">Nº DA CAT</label><input value={f.numeroCAT} onChange={e => set('numeroCAT', e.target.value)} /></div>
          </div>
          <div className="form-sub"><label>TÍTULO (COMO VOCÊ IDENTIFICA ESTE DOCUMENTO)</label><input value={f.titulo} onChange={e => set('titulo', e.target.value)} placeholder="Atestado UNIFESP — manutenção predial SJC" /></div>
          <div className="form-sub"><label>OBJETO</label><textarea rows={2} value={f.objeto} onChange={e => set('objeto', e.target.value)} /></div>

          <div className="form-sub">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
              <label style={{ margin: 0 }}>SERVIÇOS / ITENS EXECUTADOS COM QUANTIDADES</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="iBtn" onClick={() => setColar(colar === null ? '' : null)}>📋 Colar lista</button>
                <button className="iBtn" onClick={() => setServicos(a => [...a, { descricao: '', quantidade: '', unidade: '' }])}>+ Serviço</button>
              </div>
            </div>
            {colar !== null && (
              <div style={{ marginBottom: 8 }}>
                <textarea rows={4} value={colar} onChange={e => setColar(e.target.value)} style={{ width: '100%' }}
                  placeholder={'Uma linha por serviço, com a quantidade e a unidade no fim:\nManutenção predial preventiva e corretiva  5.200  m²\nOperação de subestação  12  meses'} />
                <button className="iBtn iBtn-up" onClick={aplicarColagem}>Adicionar linhas</button>
              </div>
            )}
            {servicos.length === 0 && <div style={{ fontSize: 12, color: '#94A3B8', padding: 8, textAlign: 'center', background: '#F8FAFC', borderRadius: 8 }}>Nenhum serviço. É a lista que permite comparar com o que o edital exige.</div>}
            {servicos.map((s, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 100px 70px 30px', gap: 5, marginBottom: 5 }}>
                <input placeholder="Descrição do serviço" value={s.descricao || ''} onChange={e => setServ(i, 'descricao', e.target.value)} style={{ padding: '6px 8px', fontSize: 12 }} />
                <input placeholder="Qtd" value={s.quantidade ?? ''} onChange={e => setServ(i, 'quantidade', e.target.value)} style={{ padding: '6px 8px', fontSize: 12 }} />
                <input placeholder="Unid." value={s.unidade || ''} onChange={e => setServ(i, 'unidade', e.target.value)} style={{ padding: '6px 8px', fontSize: 12 }} />
                <button className="iBtn iBtn-del" onClick={() => setServicos(a => a.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
          </div>
          <div className="form-sub"><label>OBSERVAÇÕES</label><textarea rows={2} value={f.observacoes} onChange={e => set('observacoes', e.target.value)} /></div>
          {erro && <div className="l-err" style={{ marginTop: 12 }}>{erro}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onFechar}>Cancelar</button>
          <button className="btn-primary" style={{ marginTop: 0 }} onClick={salvar} disabled={salvando || lendo || !empresaId}>
            {salvando ? 'Salvando...' : 'Salvar no acervo'}
          </button>
        </div>
      </div>
    </div>
  )
}
