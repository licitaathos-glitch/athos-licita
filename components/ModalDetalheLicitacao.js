'use client'
import { useEffect, useState } from 'react'
import ModalNovoRegistro from './ModalNovoRegistro'
import { tipoEventoInfo } from '@/lib/tiposEvento'
import { exportarExcel, numero } from '@/lib/exportarExcel'
import { FASES, opcoesFase } from '@/lib/fases'
import { nomeResultado, corResultado } from '@/lib/resultado'
import { nomeStatus } from '@/lib/statusLicitacao'
import Toggle from '@/components/Toggle'
import { precoLance } from '@/lib/preco'

// Janela com os detalhes completos de uma licitação — antes isso expandia
// dentro da própria lista; agora abre à parte, sem empurrar as outras linhas.
export default function ModalDetalheLicitacao({
  lic, fx, somenteConsulta, onMover, onStatus, onEditar, onExcluir, onFechar,
  // Quando a ficha é aberta de fora do módulo de Licitações (ex: Dashboard),
  // este botão leva para a tela de Licitações já na licitação certa.
  onIrPara,
}) {
  const l = lic
  const st = l.status || 'Aberta'
  // Por padrão só mostra os itens marcados como "vou participar" — em
  // licitações com dezenas de itens, ver todos de uma vez atrapalha
  const temParticipacaoDefinida = (l.itens || []).some(it => it.participar !== undefined)
  const [somenteParticipando, setSomenteParticipando] = useState(temParticipacaoDefinida)
  // Grupos/lotes começam recolhidos: o cabeçalho já mostra quantos itens e o
  // valor total; abre só o que se quer conferir
  const [gruposAbertos, setGruposAbertos] = useState(() => new Set())
  const alternarGrupo = g => setGruposAbertos(s => { const n = new Set(s); n.has(g) ? n.delete(g) : n.add(g); return n })
  const [novaTarefa, setNovaTarefa] = useState(false)
  const [verRegistros, setVerRegistros] = useState(false)
  const [abaReg, setAbaReg] = useState('tudo')     // tudo | evento | tarefa
  const [verAnexos, setVerAnexos] = useState(false)

  // Editais grandes vêm com 15+ anexos; listá-los soltos no rodapé virava um
  // paredão de botões. Ficam todos numa janela só.
  const anexos = l.anexos?.length ? l.anexos : (l.anexoDriveUrl ? [{ nome: 'Anexo', url: l.anexoDriveUrl }] : [])

  // Tudo que foi registrado nesta licitação (eventos e tarefas), para constar
  // aqui embaixo — antes só existia dentro do Andamento e sumia da ficha.
  const [registros, setRegistros] = useState(null)
  const [recarga, setRecarga] = useState(0)

  async function excluirRegistro(r) {
    if (!confirm(`Excluir ${r.tipo === 'tarefa' ? 'a tarefa' : 'o evento'} "${r.titulo}"?`)) return
    try {
      if (r.tipo === 'tarefa') {
        await fetch(`/api/tarefas?id=${encodeURIComponent(r.id)}`, { method: 'DELETE' })
      } else {
        await fetch('/api/calendario/eventos', {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: r.id }),
        })
      }
      setRecarga(n => n + 1)
      window.dispatchEvent(new Event('athos:registros-mudaram'))
    } catch {}
  }

  // Concluir (ou reabrir) a tarefa sem sair da janela de registros. O POST de
  // tarefas regrava a linha inteira, então manda o registro completo — não só o status.
  async function alternarConclusao(r) {
    const concluir = !r.feita
    setRegistros(lst => lst.map(x => (x.chave === r.chave ? { ...x, feita: concluir } : x)))
    try {
      const resp = await fetch('/api/tarefas', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...r.bruto, status: concluir ? 'Concluída' : 'Pendente', concluidoEm: '' }),
      }).then(x => x.json())
      if (!resp.sucesso) throw new Error(resp.erro || 'o servidor não aceitou')
      window.dispatchEvent(new Event('athos:registros-mudaram'))
    } catch (e) {
      // volta ao estado anterior: a tela nunca mostra como feito o que não foi gravado
      setRegistros(lst => lst.map(x => (x.chave === r.chave ? { ...x, feita: !concluir } : x)))
      alert(`Não consegui ${concluir ? 'concluir' : 'reabrir'} a tarefa: ${e.message}`)
    }
  }

  useEffect(() => {
    let vivo = true
    Promise.all([
      fetch('/api/calendario/eventos').then(r => r.json()).catch(() => ({})),
      fetch('/api/tarefas').then(r => r.json()).catch(() => ({})),
    ]).then(([ev, tf]) => {
      if (!vivo) return
      const meus = [
        ...(ev.sucesso ? ev.eventos : []).filter(e => String(e.licitacaoId || '') === String(l.id))
          .map(e => ({
            chave: 'e' + e.id, id: e.id, tipo: 'evento', tipoEvento: e.tipoEvento || '',
            data: e.data || '', hora: e.hora || '',
            titulo: tipoEventoInfo(e.tipoEvento).nome.split('(')[0].trim(),
            obs: e.descricao || '',
          })),
        ...(tf.sucesso ? tf.tarefas : []).filter(t => String(t.licitacaoId || '') === String(l.id))
          .map(t => ({
            chave: 't' + t.id, id: t.id, tipo: 'tarefa', tipoEvento: '',
            data: String(t.prazo || '').slice(0, 10), hora: String(t.prazo || '').slice(11, 16),
            titulo: t.titulo, obs: t.descricao || '',
            feita: t.status === 'Concluída',
            bruto: t,
          })),
      ].sort((a, b) => String(b.data + b.hora).localeCompare(String(a.data + a.hora)))
      setRegistros(meus)
    })
    return () => { vivo = false }
  }, [l.id, recarga])

  // Último evento que mexeu na sessão — é o que precisa ficar gritando na tela
  // O aviso de remarcação/suspensão só serve enquanto a nova data não chegou.
  // Depois que a hora passa ele vira ruído: a sessão já aconteceu, e a
  // informação continua guardada no histórico de registros.
  const aindaVale = r => {
    if (!r?.data) return false
    const [a, m, d] = r.data.split('-').map(Number)
    const [hh, mm] = (r.hora || '23:59').split(':').map(Number)
    return new Date(a, m - 1, d, hh || 23, mm || 59) > new Date()
  }
  const remarcacao = (registros || [])
    .filter(r => ['suspensao', 'remarcacao'].includes(r.tipoEvento))
    .filter(aindaVale)
    .sort((a, b) => String(a.data + a.hora).localeCompare(String(b.data + b.hora)))[0]

  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget) onFechar() }}>
      <div className="modal modal-lg">
        <div className="modal-hdr">
          <div>
            <div className="modal-hdr-sub">LICITAÇÃO</div>
            <div className="modal-hdr-title">{l.numeroEdital || 'Sem nº'} — {l.orgao}</div>
            <div style={{ color: 'rgba(255,255,255,.55)', fontSize: 12, marginTop: 2 }}>
              {l.empresa_nome}{l.uf ? '/' + l.uf : ''}
            </div>
          </div>
          <button className="modal-x" onClick={onFechar}>×</button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
            <span className="pill" style={{ background: fx.cor + '22', color: fx.cor }}>{fx.nome}</span>
            <span className="pill" style={{ background: '#F1F5F9', color: '#475569' }}>{nomeStatus(st)}</span>
            {l.resultado && l.resultado !== 'Aguardando' && (
              <span className="pill" style={{ background: corResultado(l.resultado) + '22', color: corResultado(l.resultado) }}>
                🏁 {nomeResultado(l.resultado)}
              </span>
            )}
          </div>

          {/* Suspensão e remarcação mudam o jogo: precisam gritar na ficha, não
              ficar escondidas no meio da lista de registros lá embaixo. */}
          {remarcacao && (
            <div style={{
              background: '#FEF3C7', border: '1.5px solid #F59E0B', borderRadius: 10,
              padding: '10px 12px', marginBottom: 14,
            }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: '#92400E' }}>
                {remarcacao.tipoEvento === 'suspensao' ? '⏸ Sessão suspensa' : '🗓️ Sessão remarcada'}
                {remarcacao.data && (
                  <> — {remarcacao.tipoEvento === 'suspensao' ? 'retorno em ' : 'nova data: '}
                    {String(remarcacao.data).split('-').reverse().join('/')}
                    {remarcacao.hora ? ` às ${remarcacao.hora}` : ''}
                  </>
                )}
              </div>
              {remarcacao.obs && (
                <div style={{ fontSize: 12, color: '#78350F', marginTop: 3 }}>{remarcacao.obs}</div>
              )}
              {l.dataSessao && (
                <div style={{ fontSize: 11.5, color: '#92400E', marginTop: 3 }}>
                  Data da sessão registrada na licitação: <strong>{l.dataSessao}</strong>
                </div>
              )}
            </div>
          )}

          <div className="detalhe-grid">
            {[['Órgão', l.orgao], ['UASG', l.uasg], ['UF', l.uf], ['Modalidade', l.modalidade], ['Portal', l.portal],
              ['Nº PNCP', l.numeroPNCP], ['Valor estimado', l.valor], ['Abertura', l.dataAbertura],
              ['Limite da proposta', l.dataLimite], ['Sessão de disputa', l.dataSessao], ['SRP', l.srp]]
              .filter(x => x[1]).map(x => (
                <div key={x[0]}><span className="dt-lbl">{x[0]}</span><span className="dt-val">{x[1]}</span></div>
              ))}
          </div>
          {l.objeto && <p style={{ marginTop: 10 }}><strong>Objeto:</strong> {l.objeto}</p>}

          {/* A observação do andamento é onde fica o que foi combinado e o que
              aconteceu na sessão — precisa aparecer ao abrir a licitação, não
              só na lista, onde vem cortada */}
          {l.observacaoDisputa && (
            <div style={{
              background: '#F8FAFC', borderLeft: '3px solid #B9A06B', borderRadius: 8,
              padding: '9px 12px', marginTop: 10, whiteSpace: 'pre-wrap',
            }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#94A3B8', marginBottom: 2 }}>OBSERVAÇÕES</div>
              <div style={{ fontSize: 12.5, color: '#2E2D2F' }}>{l.observacaoDisputa}</div>
            </div>
          )}

          {l.resultado && l.resultado !== 'Aguardando' && (
            <div className="bloco-disputa" style={{ borderColor: corResultado(l.resultado) }}>
              <strong style={{ color: corResultado(l.resultado) }}>🏁 {nomeResultado(l.resultado)}</strong>
              {l.dataHomologacao && <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 400 }}>homologada em {l.dataHomologacao}</span>}
              {l.motivo && <div style={{ marginTop: 3 }}>Motivo: {l.motivo}</div>}
              {(l.nossoLance || l.valorVencedor) && (
                <div style={{ marginTop: 3 }}>
                  {l.nossoLance && <>Nosso lance: <strong>R$ {Number(l.nossoLance).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</strong></>}
                  {l.valorVencedor && <> · Vencedor: <strong>R$ {Number(l.valorVencedor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</strong></>}
                  {l.empresaVencedora && <> ({l.empresaVencedora})</>}
                  {l.colocacao && <> · {l.colocacao}º lugar</>}
                </div>
              )}
            </div>
          )}

          {l.itens?.length > 0 && (() => {
            const itensBase = somenteParticipando ? l.itens.filter(it => it.participar !== false) : l.itens
            const temGrupos = itensBase.some(it => it.grupo)
            const grupos = temGrupos
              ? [...new Set(itensBase.map(it => it.grupo || 'Sem grupo'))]
                  .sort((a, b) => (a === 'Sem grupo') - (b === 'Sem grupo') || (parseInt(a) || 0) - (parseInt(b) || 0) || String(a).localeCompare(String(b)))
              : [null]
            const brl = v => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
            const todosAbertos = temGrupos && grupos.every(g => gruposAbertos.has(g))
            return (
              <div style={{ marginTop: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: '#64748B' }}>
                    {itensBase.length} de {l.itens.length} itens
                  </span>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {temGrupos && (
                      <button className="iBtn" onClick={() => setGruposAbertos(todosAbertos ? new Set() : new Set(grupos))}>
                        {todosAbertos ? '▴ Recolher grupos' : '▾ Expandir grupos'}
                      </button>
                    )}
                    {/* Exporta exatamente o que está na tela, respeitando o
                        filtro "somente participando" — valores como número,
                        para o Excel somar sem precisar converter nada. */}
                    <button className="iBtn" onClick={() => exportarExcel(
                      itensBase.map((it, i) => ({
                        'Nº': it.numero ?? (i + 1),
                        Grupo: it.grupo || '',
                        Descrição: it.descricao || '',
                        Qtd: numero(it.quantidade),
                        Un: it.unidade || '',
                        'Vl. unit. estimado': numero(it.valorUnitarioRef),
                        'Vl. total estimado': numero(it.valorUnitarioRef) && numero(it.quantidade)
                          ? numero(it.valorUnitarioRef) * numero(it.quantidade) : '',
                        'Valor mínimo': numero(it.meuValor),
                        'Nosso lance': numero(it.lanceFinal),
                        Colocação: it.colocacao || '',
                        Vencedor: it.vencedor || '',
                        Participar: it.participar === false ? 'Não' : 'Sim',
                      })),
                      `Itens ${l.numeroEdital || l.numeroPNCP || 'licitacao'}`,
                      'Itens',
                    )}>⬇ Excel</button>
                    {temParticipacaoDefinida && (
                      <Toggle ligado={somenteParticipando} onChange={setSomenteParticipando} label="Somente participando" />
                    )}
                  </div>
                </div>
                {itensBase.length === 0 && (
                  <div style={{ color: '#94A3B8', fontSize: 12.5, padding: '10px 0' }}>
                    Nenhum item marcado para participar ainda — desligue o filtro acima para ver todos.
                  </div>
                )}
              <div style={{ overflowX: 'auto' }}>
                {grupos.map((g, gi) => (
                  <div key={gi} style={{ marginBottom: temGrupos ? 8 : 0 }}>
                    {temGrupos && (() => {
                      const its = itensBase.filter(it => (it.grupo || 'Sem grupo') === g)
                      const total = its.reduce((t, it) => t + (Number(it.quantidade) || 0) * (Number(it.valorUnitarioRef) || 0), 0)
                      const semValor = its.filter(it => !Number(it.valorUnitarioRef)).length
                      const lances = its.some(it => it.lanceFinal)
                        ? its.reduce((t, it) => t + precoLance(it) * (Number(it.quantidade) || 0), 0) : null
                      const participa = its.every(it => it.participar !== false)
                      const aberto = gruposAbertos.has(g)
                      return (
                        <div onClick={() => alternarGrupo(g)} title={aberto ? 'Recolher' : 'Ver os itens do grupo'}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', cursor: 'pointer',
                            background: '#F1F5F9', border: '1px solid #E2E8F0', borderRadius: 8, padding: '8px 12px',
                            marginBottom: aberto ? 6 : 0, opacity: participa ? 1 : .6 }}>
                          <span style={{ color: '#145653', width: 12 }}>{aberto ? '▾' : '▸'}</span>
                          <strong style={{ color: '#145653', fontSize: 13 }}>📦 {g === 'Sem grupo' ? 'Sem grupo' : 'Grupo ' + g}</strong>
                          <span style={{ fontSize: 12, color: '#64748B' }}>
                            {its.length} {its.length === 1 ? 'item' : 'itens'}{!participa ? ' · não participamos' : ''}
                          </span>
                          <span style={{ marginLeft: 'auto', textAlign: 'right', fontSize: 12.5 }}>
                            <span style={{ color: '#64748B' }}>Total estimado </span>
                            <strong style={{ color: '#145653' }} title={semValor ? `${semValor} item(ns) sem valor estimado — total incompleto` : ''}>
                              {brl(total)}{semValor ? ' *' : ''}
                            </strong>
                            {lances !== null && <><span style={{ color: '#64748B' }}> · Nossos lances </span><strong style={{ color: '#16A34A' }}>{brl(lances)}</strong></>}
                          </span>
                        </div>
                      )
                    })()}
                    {(!temGrupos || gruposAbertos.has(g)) && <>
                    <table className="itens-tbl">
                      <thead><tr><th style={{ width: 46 }}>Nº</th><th>Descrição</th><th>Qtd</th><th>Un</th>
                        <th style={{ textAlign: 'right' }}>Vl. estimado</th>
                        {itensBase.some(it => it.meuValor) && <th style={{ textAlign: 'right' }}>Valor mínimo</th>}
                        {itensBase.some(it => it.lanceFinal) && <th style={{ textAlign: 'right' }}>Nosso lance</th>}
                        {itensBase.some(it => it.colocacao) && <th>Colocação</th>}
                        {itensBase.some(it => it.vencedorNome || it.vencedorPreco) && <th>Vencedor</th>}
                      </tr></thead>
                      <tbody>
                        {itensBase.filter(it => !temGrupos || (it.grupo || 'Sem grupo') === g).map((it, i) => (
                          <tr key={i} style={{ opacity: it.participar === false ? .45 : 1 }}>
                            <td style={{ color: '#64748B', fontWeight: 600 }}>{it.numero ?? ''}</td>
                            <td style={{ maxWidth: 320 }}>{it.descricao}</td>
                            <td>{it.quantidade}</td><td>{it.unidade}</td>
                            <td style={{ textAlign: 'right' }}>{it.valorUnitarioRef ? Number(it.valorUnitarioRef).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : 'Não informado'}</td>
                            {itensBase.some(x => x.meuValor) && (
                              <td style={{ textAlign: 'right' }}>
                                {it.meuValor
                                  ? (it.formaValor === 'desconto'
                                      ? it.meuValor + '% desc.'
                                      : Number(it.meuValor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
                                  : '—'}
                              </td>
                            )}
                            {itensBase.some(x => x.lanceFinal) && (
                              <td style={{ textAlign: 'right' }}>{it.lanceFinal ? Number(it.lanceFinal).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '—'}</td>
                            )}
                            {itensBase.some(x => x.colocacao) && <td>{it.colocacao || '—'}</td>}
                            {itensBase.some(x => x.vencedorNome || x.vencedorPreco) && (
                              <td>{it.vencedorNome || '—'}{it.vencedorPreco ? ' · ' + Number(it.vencedorPreco).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : ''}</td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {itensBase.some(it => it.lanceFinal) && !temGrupos && (
                      <div style={{ textAlign: 'right', fontSize: 12.5, fontWeight: 700, color: '#16A34A', marginTop: 6 }}>
                        Total dos nossos lances: {itensBase.filter(it => !temGrupos || (it.grupo || 'Sem grupo') === g)
                          .reduce((s, it) => s + precoLance(it) * (Number(it.quantidade) || 0), 0)
                          .toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                      </div>
                    )}
                    </>}
                  </div>
                ))}
              </div>
              </div>
            )
          })()}
        </div>

        <div className="modal-foot" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
          {onIrPara && (
            <button className="iBtn iBtn-up" onClick={() => onIrPara(l)}>➡️ Ir para a licitação</button>
          )}
          {l.link && <a href={l.link} target="_blank" rel="noreferrer" className="iBtn">↗ Edital</a>}
          <a href={`/dashboard/licitacoes/resumo?id=${l.id}`} target="_blank" rel="noreferrer" className="iBtn">📄 Resumo (PDF)</a>
          <button className="iBtn" onClick={() => setVerRegistros(true)}>
            📌 Registros{registros?.length ? ` (${registros.length})` : ''}
          </button>
          {anexos.length > 0 && (
            <button className="iBtn" onClick={() => setVerAnexos(true)}>📎 Anexos ({anexos.length})</button>
          )}

          {!somenteConsulta && <>
            <select className="mover-fase-sel" value={fx.id} title="Mover para outra fase"
              onChange={e => { if (e.target.value !== fx.id) onMover(l, e.target.value) }}>
              {opcoesFase(fx.id).map(x => <option key={x.id} value={x.id}>{x.nome}</option>)}
            </select>
            <button className="iBtn" onClick={() => onStatus(l)}>📈 Andamento</button>
            <button className="iBtn" onClick={() => onEditar(l)}>✏️ Editar</button>
            <button className="iBtn iBtn-del" onClick={() => onExcluir(l)}>🗑 Excluir</button>
          </>}
        </div>
      </div>


      {verRegistros && (
        <div className="overlay" onClick={e => { if (e.target === e.currentTarget) setVerRegistros(false) }}>
          <div className="modal modal-lg">
            <div className="modal-hdr">
              <div>
                <div className="modal-hdr-sub">LICITAÇÃO {l.numeroEdital || ''}</div>
                <div className="modal-hdr-title">Registros e eventos</div>
              </div>
              <button className="modal-x" onClick={() => setVerRegistros(false)}>×</button>
            </div>
            <div className="modal-body">
          <div>
            {!somenteConsulta && (
              <button className="iBtn iBtn-up" style={{ marginBottom: 10 }} onClick={() => setNovaTarefa(true)}>
                + Nova tarefa ou evento
              </button>
            )}
            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              {[['tudo', 'Tudo'], ['evento', '📅 Eventos'], ['tarefa', '✔️ Tarefas']].map(([id, rot]) => {
                const qtd = id === 'tudo' ? (registros || []).length : (registros || []).filter(r => r.tipo === id).length
                const ativo = abaReg === id
                return (
                  <div key={id} onClick={() => setAbaReg(id)}
                    style={{
                      flex: 1, textAlign: 'center', padding: '8px 10px', borderRadius: 9, cursor: 'pointer',
                      fontSize: 12.5, fontWeight: 700,
                      border: '1.5px solid ' + (ativo ? '#145653' : '#E2E8F0'),
                      background: ativo ? '#145653' : '#fff', color: ativo ? '#fff' : '#64748B',
                    }}>
                    {rot} ({qtd})
                  </div>
                )
              })}
            </div>
            {registros === null && <p style={{ fontSize: 12, color: '#94A3B8' }}>Carregando...</p>}
            {registros && registros.length === 0 && (
              <p style={{ fontSize: 12, color: '#94A3B8' }}>Nada registrado nesta licitação ainda.</p>
            )}

            {registros && registros.filter(r => abaReg === 'tudo' || r.tipo === abaReg).length === 0 && registros.length > 0 && (
              <p style={{ fontSize: 12, color: '#94A3B8' }}>Nenhum registro deste tipo.</p>
            )}

            {registros && registros.filter(r => abaReg === 'tudo' || r.tipo === abaReg).map(r => {
              const dataBR = r.data ? String(r.data).split('-').reverse().join('/') : 'sem data'
              const destaque = ['suspensao', 'remarcacao'].includes(r.tipoEvento)
              return (
                <div key={r.chave} style={{
                  display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 10px',
                  borderRadius: 8, marginBottom: 6,
                  background: destaque ? '#FEF3C7' : '#F8FAFC',
                  borderLeft: '3px solid ' + (destaque ? '#B45309' : r.tipo === 'tarefa' ? '#0F766E' : '#9333EA'),
                }}>
                  <span style={{ fontSize: 14 }}>
                    {r.tipo === 'tarefa' ? (r.feita ? '✅' : '✔️') : tipoEventoInfo(r.tipoEvento).ico}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: r.feita ? '#94A3B8' : '#2E2D2F', textDecoration: r.feita ? 'line-through' : 'none' }}>
                      {dataBR}{r.hora ? ` às ${r.hora}` : ''} — {r.titulo}
                      {r.tipo === 'tarefa' && r.feita && <span className="pill pill-green" style={{ marginLeft: 6 }}>feita</span>}
                    </div>
                    <div style={{ fontSize: 11.5, color: r.obs ? '#374151' : '#94A3B8', marginTop: 2 }}>
                      <strong style={{ color: '#64748B' }}>Observação:</strong> {r.obs || 'sem observação'}
                    </div>
                  </div>
                  {!somenteConsulta && r.tipo === 'tarefa' && (
                    <button className={'iBtn' + (r.feita ? '' : ' iBtn-up')}
                      title={r.feita ? 'Voltar a tarefa para pendente' : 'Marcar a tarefa como concluída'}
                      onClick={() => alternarConclusao(r)}>
                      {r.feita ? '↩ reabrir' : '✓ concluir'}
                    </button>
                  )}
                  {!somenteConsulta && (
                    <button className="iBtn iBtn-del" title="Excluir registro"
                      onClick={() => excluirRegistro(r)}>×</button>
                  )}
                </div>
              )
            })}
          </div>
            </div>
          </div>
        </div>
      )}

      {verAnexos && (
        <div className="overlay" onClick={e => { if (e.target === e.currentTarget) setVerAnexos(false) }}>
          <div className="modal">
            <div className="modal-hdr">
              <div>
                <div className="modal-hdr-sub">LICITAÇÃO {l.numeroEdital || ''}</div>
                <div className="modal-hdr-title">Anexos ({anexos.length})</div>
              </div>
              <button className="modal-x" onClick={() => setVerAnexos(false)}>×</button>
            </div>
            <div className="modal-body">
              {anexos.map((a, i) => (
                <a key={i} href={a.url} target="_blank" rel="noreferrer"
                  style={{
                    display: 'block', padding: '9px 10px', borderRadius: 8, marginBottom: 6,
                    background: '#F8FAFC', borderLeft: '3px solid #145653',
                    fontSize: 12.5, color: '#145653', fontWeight: 600, textDecoration: 'none',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                  📎 {a.nome}
                </a>
              ))}
            </div>
          </div>
        </div>
      )}

      {novaTarefa && (
        <ModalNovoRegistro
          empresaId={l.empresa_id} empresaNome={l.empresa_nome}
          licitacaoId={l.id} licitacaoEdital={l.numeroEdital || ''}
          onFechar={() => setNovaTarefa(false)}
          onSalvo={() => setRecarga(n => n + 1)}
        />
      )}
    </div>
  )
}
