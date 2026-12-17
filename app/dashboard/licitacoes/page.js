'use client'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ehCompactado, descompactarAnexo, textoResultado, ehWordNome, converterWordAnexo } from '@/lib/descompactarClient'
import { lerGruposDoTexto, aplicarGruposLidos } from '@/lib/gruposTexto'
import { chaveNome } from '@/lib/chaveNome'
import { anexarArquivoPNCP } from '@/lib/anexoPncpClient'
import { useSearchParams } from 'next/navigation'
import { useApp } from '@/lib/AppContext'
import { UFS } from '@/lib/pncpComum'
import { enviarAoGAS, lerBase64 } from '@/lib/gasClient'
import ModalStatus from '@/components/ModalStatus'
import { nomeResultado, corResultado } from '@/lib/resultado'
import { exportarExcel, numero } from '@/lib/exportarExcel'
import ListaLicitacoes from '@/components/ListaLicitacoes'
import { FASES, FAIXA_DIA, FAIXA_SUSPENSAS, faixaDe, normalizarFase } from '@/lib/fases'
import { STATUS_LIC, corStatus, nomeStatus } from '@/lib/statusLicitacao'

const MODAL_NOMES = ['Pregão Eletrônico', 'Pregão Presencial', 'Concorrência Eletrônica',
  'Concorrência Presencial', 'Dispensa', 'Inexigibilidade']

const brParaInput = v => {
  const m = String(v || '').match(/(\d{2})\/(\d{2})\/(\d{4})\s*(\d{2}:\d{2})?/)
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4] || '00:00'}` : ''
}
const inputParaBr = v => {
  if (!v) return ''
  const [d, h] = String(v).split('T')
  const p = d.split('-')
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}${h ? ' ' + h : ''}` : ''
}
const PART = { Sim: 'pill-green', 'Não': 'pill-red', Pendente: 'pill-amber' }

function LicitacoesConteudo() {
  const { usuario, empresaAtual, empresas } = useApp()
  const perfil = String(usuario?.perfil || '').toLowerCase()
  const somenteConsulta = perfil === 'empresa'

  const [lics, setLics] = useState(null)
  const [erro, setErro] = useState('')
  const [busca, setBusca] = useState('')
  const [status, setStatus] = useState('')
  const [filtroFase, setFiltroFase] = useState('')
  const [filtroOrgao, setFiltroOrgao] = useState('')
  const [filtroData, setFiltroData] = useState('')
  const [editando, setEditando] = useState(null)
  const [modalStatus, setModalStatus] = useState(null)
  const [vista, setVista] = useState('fases')

  const params = useSearchParams()
  const idDaUrl = params.get('id')

  // Eventos e tarefas de todas as licitações, agrupados por licitação, para a
  // lista mostrar os registros embaixo de cada uma.
  const [registrosPorLic, setRegistrosPorLic] = useState({})
  const carregarRegistros = useCallback(() => {
    Promise.all([
      fetch('/api/calendario/eventos').then(r => r.json()).catch(() => ({})),
      fetch('/api/tarefas').then(r => r.json()).catch(() => ({})),
    ]).then(([ev, tf]) => {
      const mapa = {}
      const juntar = r => {
        if (!r.licitacaoId) return
        ;(mapa[r.licitacaoId] = mapa[r.licitacaoId] || []).push(r)
      }
      ;(ev.sucesso ? ev.eventos : []).forEach(e => juntar({
        chave: 'e' + e.id, tipo: 'evento', tipoEvento: e.tipoEvento || '',
        data: e.data || '', hora: e.hora || '',
        titulo: (e.titulo || '').replace(/^\S+\s/, ''), obs: e.descricao || '',
        licitacaoId: String(e.licitacaoId || ''),
      }))
      ;(tf.sucesso ? tf.tarefas : []).forEach(t => juntar({
        chave: 't' + t.id, tipo: 'tarefa', tipoEvento: '',
        data: String(t.prazo || '').slice(0, 10), hora: String(t.prazo || '').slice(11, 16),
        titulo: t.titulo, obs: t.descricao || '', feita: t.status === 'Concluída',
        licitacaoId: String(t.licitacaoId || ''),
      }))
      Object.values(mapa).forEach(l => l.sort((a, b) => String(b.data + b.hora).localeCompare(String(a.data + a.hora))))
      setRegistrosPorLic(mapa)
    })
  }, [])

  // A janela de Registros (dentro da ficha) avisa quando conclui ou exclui algo,
  // para o resumo embaixo de cada licitação na lista não ficar desatualizado
  useEffect(() => {
    carregarRegistros()
    window.addEventListener('athos:registros-mudaram', carregarRegistros)
    return () => window.removeEventListener('athos:registros-mudaram', carregarRegistros)
  }, [carregarRegistros])

  const carregar = useCallback(() => {
    fetch('/api/licitacoes').then(r => r.json())
      .then(r => { r.sucesso ? setLics(r.licitacoes) : setErro(r.erro || 'Erro ao carregar.') })
      .catch(() => setErro('Erro de conexão.'))
  }, [])

  useEffect(() => { carregar() }, [carregar])

  if (erro) return <div style={{ padding: 40, textAlign: 'center', color: '#DC2626' }}>{erro}</div>
  if (!lics) return <div style={{ padding: 40, textAlign: 'center', color: '#64748B' }}>Carregando...</div>

  const empresaSel = empresaAtual !== 'todas' ? String(empresaAtual) : null
  const empresaNome = empresaSel ? (empresas.find(e => String(e.id) === empresaSel)?.nome || '') : 'Todas as empresas'
  const base = empresaSel ? lics.filter(l => l.empresa_id === empresaSel) : lics

  // Data da licitação (para exibir e filtrar): usa a primeira que existir
  const dataDaLicISO = l => {
    const v = l.dataSessao || l.dataLimite || l.dataAbertura || ''
    const m = String(v).match(/(\d{2})\/(\d{2})\/(\d{4})/)
    return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
  }

  const orgaosDisponiveis = [...new Set(base.map(l => l.orgao).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'))

  const lista = base.filter(l => {
    if (status && (l.status || 'Aberta') !== status) return false
    if (filtroFase) {
      // "Licitações do dia" e "Suspensas" são faixas derivadas; as demais opções são a fase da licitação
      const faixaExtra = filtroFase === FAIXA_DIA.id || filtroFase === FAIXA_SUSPENSAS.id
      if (faixaExtra) { if (faixaDe(l, { registros: registrosPorLic[l.id] || [] }) !== filtroFase) return false }
      else if (normalizarFase(l.fase || 'Em analise') !== filtroFase) return false
    }
    if (filtroOrgao && l.orgao !== filtroOrgao) return false
    if (filtroData && dataDaLicISO(l) !== filtroData) return false
    const q = busca.toLowerCase()
    if (q && ![l.objeto, l.orgao, l.uasg, l.numeroEdital, l.portal, l.uf].join(' ').toLowerCase().includes(q)) return false
    return true
  })

  const abertas = base.filter(l => l.status === 'Aberta').length
  const vaiParticipar = base.filter(l => l.participar === 'Sim').length

  async function moverFase(lic, novaFase) {
    // Atualização otimista: move na tela e grava em seguida
    setLics(atual => atual.map(l => l.id === lic.id ? { ...l, fase: novaFase } : l))
    const extras = {}
    if (novaFase === 'Descartado' && (!lic.resultado || lic.resultado === 'Aguardando')) {
      extras.participar = 'Não'
    }
    if (novaFase === 'Finalizada') extras.status = 'Encerrada'
    // Ao tirar de Finalizada/Descartado, limpa o desfecho — senão a licitação
    // volta sozinha para lá na próxima leitura e parece travada
    const eraFinal = ['Finalizada', 'Descartado', 'Excluida'].includes(lic.fase)
    const virouAberta = !['Finalizada', 'Descartado', 'Excluida'].includes(novaFase)
    if (eraFinal && virouAberta) {
      extras.resultado = 'Aguardando'
      extras.motivo = ''
      extras.status = 'Aberta'
      if (lic.participar === 'Não') extras.participar = 'Pendente'
    }
    const r = await fetch('/api/licitacoes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: lic.id, empresa_id: lic.empresa_id, objeto: lic.objeto, fase: novaFase, ...extras }),
    }).then(x => x.json())
    if (!r.sucesso) { alert(r.erro || 'Erro ao mover.'); carregar() }
    else if (novaFase === 'Finalizada' && (!lic.resultado || lic.resultado === 'Aguardando')) {
      setModalStatus({ ...lic, fase: novaFase })
    }
  }

  async function excluir(lic) {
    if (!confirm('Excluir a licitação "' + (lic.numeroEdital || lic.objeto || '').slice(0, 60) + '"?\n\nEla sai da lista principal e do relatório mensal, mas fica guardada na aba "Excluída" — dá para restaurá-la depois.')) return
    const r = await fetch('/api/licitacoes', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: lic.id }),
    }).then(x => x.json())
    if (r.sucesso) { setAberta(null); setModalStatus(null); carregar() }
    else alert(r.erro || 'Erro ao excluir.')
  }

  async function decidir(lic, valor) {
    const r = await fetch('/api/licitacoes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: lic.id, empresa_id: lic.empresa_id, objeto: lic.objeto, participar: valor }),
    }).then(x => x.json())
    if (r.sucesso) carregar(); else alert(r.erro || 'Erro.')
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="sec-title">Licitações</h2>
          <p className="sec-sub">{empresaNome}{somenteConsulta ? ' · modo consulta' : ''}</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {perfil === 'adm' && (
            <a href="/dashboard/importar-licitacoes" className="btn-ghost">⬆ Importar planilha</a>
          )}
          {!somenteConsulta && (
            <button className="btn-primary" style={{ marginTop: 0 }} onClick={() => setEditando({})}>+ Incluir licitação</button>
          )}
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi"><div className="kpi-val kv-navy">{base.filter(l => normalizarFase(l.fase) !== 'Excluida').length}</div><div className="kpi-label">Licitações salvas</div></div>
        <div className="kpi"><div className="kpi-val kv-green">{abertas}</div><div className="kpi-label">Abertas</div></div>
        <div className="kpi"><div className="kpi-val kv-amber">{vaiParticipar}</div><div className="kpi-label">Vamos participar</div></div>
      </div>



      <div className="filtro-bar">
        <input className="busca-input" placeholder="Buscar por objeto, órgão, edital, portal..." value={busca} onChange={e => setBusca(e.target.value)} />

        <select className="filtro-select" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">Todos os status</option>
          {STATUS_LIC.map(x => <option key={x.id} value={x.id}>{x.nome}</option>)}
        </select>

        {vista === 'lista' && (
          <select className="filtro-select" value={filtroFase} onChange={e => setFiltroFase(e.target.value)}>
            <option value="">Todas as fases</option>
            {FASES.map(f => <option key={f.id} value={f.id}>{f.nome}</option>)}
            <option value={FAIXA_DIA.id}>{FAIXA_DIA.nome}</option>
            <option value={FAIXA_SUSPENSAS.id}>{FAIXA_SUSPENSAS.nome}</option>
          </select>
        )}

        <select className="filtro-select" value={filtroOrgao} onChange={e => setFiltroOrgao(e.target.value)}>
          <option value="">Todos os órgãos</option>
          {orgaosDisponiveis.map(o => <option key={o} value={o}>{o.length > 40 ? o.slice(0, 40) + '…' : o}</option>)}
        </select>

        <input type="date" className="filtro-data" value={filtroData} onChange={e => setFiltroData(e.target.value)}
          title="Data da licitação (sessão, limite ou abertura)" />

        {(status || filtroFase || filtroOrgao || filtroData || busca) && (
          <button className="iBtn" onClick={() => { setStatus(''); setFiltroFase(''); setFiltroOrgao(''); setFiltroData(''); setBusca('') }}>
            ✕ Limpar filtros
          </button>
        )}

        {/* Exporta a lista como ela está na tela — com os filtros aplicados */}
        <button className="iBtn" disabled={!lista.length} onClick={() => exportarExcel(
          lista.map(l => ({
            Edital: l.numeroEdital || '',
            'Nº PNCP': l.numeroPNCP || '',
            Empresa: l.empresa_nome || '',
            Órgão: l.orgao || '',
            UASG: l.uasg || '',
            UF: l.uf || '',
            Modalidade: l.modalidade || '',
            Portal: l.portal || '',
            SRP: l.srp || '',
            Objeto: l.objeto || '',
            'Valor estimado': numero(l.valor),
            Abertura: l.dataAbertura || '',
            'Limite da proposta': l.dataLimite || '',
            'Sessão de disputa': l.dataSessao || '',
            Fase: l.fase || '',
            Status: l.status || '',
            Resultado: nomeResultado(l.resultado) || '',
            'Nº proposta': l.numeroProposta || '',
            'Nº cotação': l.numerosCotacao || '',
            Itens: (l.itens || []).length,
            Observações: l.observacaoDisputa || '',
            Link: l.link || '',
          })),
          `Licitacoes ${new Date().toLocaleDateString('pt-BR').replace(/\//g, '-')}`,
          'Licitações',
        )}>⬇ Excel ({lista.length})</button>

        <div className="vista-toggle">
          <button className={vista === 'fases' ? 'on' : ''} onClick={() => setVista('fases')}>⊞ Por fase</button>
          <button className={vista === 'lista' ? 'on' : ''} onClick={() => setVista('lista')}>☰ Lista</button>
        </div>
      </div>

      {vista === 'fases' && (
        <ListaLicitacoes
          licitacoes={lista}
          somenteConsulta={somenteConsulta}
          onMover={moverFase}
          onStatus={setModalStatus}
          onEditar={setEditando}
          onExcluir={excluir}
          abrirId={idDaUrl}
          registrosPorLic={registrosPorLic}
        />
      )}

      {lista.length === 0 && <div style={{ color: '#94A3B8', fontSize: 13 }}>Nenhuma licitação. Use Oportunidades para trazer do PNCP ou inclua manualmente.</div>}

      {vista === 'lista' && (
        <ListaLicitacoes
          licitacoes={lista}
          somenteConsulta={somenteConsulta}
          onMover={moverFase}
          onStatus={setModalStatus}
          onEditar={setEditando}
          onExcluir={excluir}
          abrirId={idDaUrl}
          registrosPorLic={registrosPorLic}
          planas
        />
      )}

      {modalStatus && (
        <ModalStatus lic={modalStatus} onFechar={() => setModalStatus(null)}
          onSalvo={() => { setModalStatus(null); carregar() }}
          onAtualizado={carregar} />
      )}

      {editando && (
        <ModalLic lic={editando} empresaId={editando.empresa_id || empresaSel || ''} empresas={empresas}
          onFechar={() => setEditando(null)} onSalvo={() => { setEditando(null); carregar() }} />
      )}
    </div>
  )
}

function ModalLic({ lic, empresaId, empresas = [], onFechar, onSalvo }) {
  const ed = !!lic.id
  // A empresa passou a ser escolhida aqui dentro, e pode ser trocada depois:
  // antes vinha travada da barra lateral e, para corrigir, só excluindo e
  // cadastrando de novo.
  const [empresaEscolhida, setEmpresaEscolhida] = useState(empresaId || '')
  // Empresa suspensa/inabilitada sai da lista de ativas, mas se a licitação já
  // era dela ela precisa continuar aparecendo — senão a edição mostraria o
  // campo em branco e perderia o vínculo ao salvar.
  const opcoesEmpresa = ed && lic.empresa_id && !empresas.some(e => String(e.id) === String(lic.empresa_id))
    ? [...empresas, { id: lic.empresa_id, nome: (lic.empresa_nome || 'Empresa') + ' (inativa)' }]
    : empresas
  const empresaNome = empresas.find(e => String(e.id) === String(empresaEscolhida))?.nome || ''
  const [linkPncp, setLinkPncp] = useState('')
  const [extraindo, setExtraindo] = useState(false)
  const [f, setF] = useState({
    objeto: lic.objeto || '', numeroEdital: lic.numeroEdital || '', numeroPNCP: lic.numeroPNCP || '',
    modalidade: lic.modalidade || '', portal: lic.portal || '', uf: lic.uf || '', orgao: lic.orgao || '', uasg: lic.uasg || '',
    valor: lic.valor || '', dataAbertura: brParaInput(lic.dataAbertura), dataLimite: brParaInput(lic.dataLimite),
    dataSessao: brParaInput(lic.dataSessao),
    srp: lic.srp || 'Não', status: lic.status || 'Aberta', link: lic.link || '',
    semDataRetorno: lic.semDataRetorno === 'Sim',
    anexoDriveId: lic.anexoDriveId || '', anexoDriveUrl: lic.anexoDriveUrl || '',
  })
  const [itens, setItens] = useState(lic.itens || [])
  const [buscaItemLic, setBuscaItemLic] = useState('')
  const [grupoAtual, setGrupoAtual] = useState('')
  const [faixaAberta, setFaixaAberta] = useState(false)
  const [faixaTxt, setFaixaTxt] = useState('')
  const [portais, setPortais] = useState([])
  const [novoPortal, setNovoPortal] = useState('')
  const [buscandoItens, setBuscandoItens] = useState(false)
  const [buscandoAnexosPNCP, setBuscandoAnexosPNCP] = useState(false)
  const [progAnexos, setProgAnexos] = useState(null)   // etapa + situação de cada documento
  const pararAnexosRef = useRef(false)
  const anexosRef = useRef([])
  const [anexos, setAnexos] = useState(() => {
    if (Array.isArray(lic.anexos) && lic.anexos.length) return lic.anexos
    return lic.anexoDriveUrl ? [{ nome: 'Edital', url: lic.anexoDriveUrl, id: lic.anexoDriveId || '' }] : []
  })
  // O laço que anexa os documentos do PNCP é assíncrono e precisa enxergar a
  // lista ATUAL, não a do render em que ele começou
  anexosRef.current = anexos
  const itensRef = useRef([])
  itensRef.current = itens
  const [enviandoAnexo, setEnviandoAnexo] = useState(false)
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState('')
  const [salvando, setSalvando] = useState(false)

  const set = (k, v) => setF(o => ({ ...o, [k]: v }))

  useEffect(() => {
    fetch('/api/portais').then(r => r.json())
      .then(r => { if (r.sucesso) setPortais(r.portais) })
      .catch(() => {})
  }, [])

  // Referência do processo no PNCP. O campo "Link do edital" é sobrescrito pelo
  // link do portal de origem (Comprasnet, BLL...) depois da extração, e uma
  // licitação salva pelas Oportunidades já nasce assim — por isso o nº de
  // controle PNCP vem antes dele.
  // Referência para extrair: o que estiver no campo de cima; senão o nº PNCP;
  // senão o link do edital (pode ser de outro portal, como a BLL)
  const ehRefPncp = v => /pncp\.gov\.br|\d{14}-\d+-\d+\/\d{4}/i.test(String(v || ''))
  const refPNCP = () => (linkPncp.trim() || f.numeroPNCP?.trim() || f.link?.trim() || '')
  // Para itens e arquivos: sempre o PNCP quando houver (link de portal não serve)
  const refSoPNCP = () => [linkPncp.trim(), f.numeroPNCP?.trim(), f.link?.trim()].find(ehRefPncp) || refPNCP()

  // Busca os itens no PNCP a partir da referência disponível
  async function importarItens() {
    const alvo = refSoPNCP()
    if (alvo && !ehRefPncp(alvo)) { setErro('Os itens vêm do PNCP: clique em "🔍 Extrair" para eu achar esta licitação no PNCP (ou cole o link do PNCP no campo de cima).'); return }
    if (!alvo) { setErro('Informe o link do PNCP (ou o nº de controle PNCP) para importar os itens.'); return }
    setErro(''); setBuscandoItens(true)
    try {
      const r = await fetch('/api/licitacoes/extrair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ link: alvo }),
      }).then(x => x.json())
      if (!r.sucesso) setErro(r.erro || 'Não foi possível importar os itens.')
      else if (r.dados?.itens?.length) {
        const { lista, aviso } = gruposAoImportar(r.dados)
        setItens(lista)
        setOk(r.dados.itens.length + ' itens importados do PNCP. ' + aviso)
      }
      else setErro('O PNCP não retornou itens para esta licitação. Inclua manualmente.')
    } catch { setErro('Erro de conexão.') }
    setBuscandoItens(false)
  }

  // "2027-01-08T11:00" → "08/01/2027 11:00"
  const isoParaTexto = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})T?(\d{2}:\d{2})?/); return m ? `${m[3]}/${m[2]}/${m[1]}${m[4] ? ' ' + m[4] : ''}` : v }

  async function extrair() {
    const alvo = refPNCP()
    if (!alvo && !(f.numeroEdital?.trim() && f.orgao?.trim())) {
      setErro('Cole o link da licitação (PNCP ou BLL) — ou preencha o Nº do edital e o Órgão para eu procurar no PNCP.'); return
    }
    setErro(''); setOk(''); setExtraindo(true)
    const post = corpo => fetch('/api/licitacoes/extrair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    }).then(x => x.json())
    try {
      const r = await post({ link: alvo, numeroEdital: f.numeroEdital, orgao: f.orgao, uf: f.uf })
      if (!r.sucesso) { setErro((r.erro || 'Não foi possível extrair.') + (r.detalhe?.length ? ' [' + r.detalhe.join(' · ') + ']' : '')); return }
      let d = r.dados
      let avisoPortal = ''
      let linkArquivos = alvo

      // Licitação de outro portal (BLL...): os dados do processo e as datas vêm
      // do portal; itens, nº PNCP, UASG, SRP e arquivos vêm do PNCP, onde o
      // edital também é publicado. O portal manda nas datas e no link.
      if (r.outroPortal) {
        avisoPortal = (r.avisos || []).join(' ') + ' '
        linkArquivos = r.linkPncp || ''
        if (r.linkPncp) {
          setOk(`Dados lidos ${d.portal ? 'da ' + d.portal : 'do portal'}. ${avisoPortal}Buscando os itens no PNCP…`)
          const p = await post({ link: r.linkPncp }).catch(e => ({ sucesso: false, erro: e.message }))
          if (p.sucesso) {
            const pd = p.dados
            const doPortal = {}
            ;['portal', 'modalidade', 'dataAberturaISO', 'dataLimiteISO', 'dataSessaoISO', 'link'].forEach(k => { if (d[k]) doPortal[k] = d[k] })
            d = { ...pd, ...doPortal,
              numeroEdital: d.numeroEdital || pd.numeroEdital,
              objeto: pd.objeto || d.objeto,
              valorEstimado: pd.valorEstimado || d.valorEstimado,
              uf: pd.uf || d.uf || r.ufPncp, numeroPNCP: pd.numeroPNCP || r.numeroPNCP }
          } else {
            d = { ...d, numeroPNCP: r.numeroPNCP, uf: d.uf || r.ufPncp }
            avisoPortal += `⚠️ Achei no PNCP, mas não consegui ler os itens (${p.erro}) — use "⬇ Importar do PNCP" em instantes. `
          }
        }
      }

      // Licitação alterada (novo prazo de propostas): a data da sessão
      // acompanha o novo limite quando estava vazia, quando era igual ao
      // limite antigo, ou quando ficaria ANTES do novo limite — a disputa
      // não acontece antes de acabar o prazo de propostas. Sessão marcada à
      // mão para depois do limite continua como está. Se o portal informa a
      // data da disputa (BLL), vale a do portal.
      const novoLimite = d.dataLimiteISO || ''
      const sessaoAtual = f.dataSessao || ''
      const sessaoPortal = d.dataSessaoISO || ''
      const seguirLimite = !sessaoPortal && !!novoLimite && (
        !sessaoAtual || sessaoAtual < novoLimite ||
        (sessaoAtual === f.dataLimite && novoLimite !== f.dataLimite))
      const novaSessao = sessaoPortal || (seguirLimite ? novoLimite : '')
      const avisoSessao = novaSessao && sessaoAtual && sessaoAtual !== novaSessao
        ? `📅 Data da sessão atualizada: ${isoParaTexto(sessaoAtual)} → ${isoParaTexto(novaSessao)}${sessaoPortal ? ' (início da disputa no portal)' : ' (acompanha o novo limite da proposta)'}. `
        : ''
      setF(o => ({
        ...o,
        objeto: d.objeto || o.objeto, numeroEdital: d.numeroEdital || o.numeroEdital,
        numeroPNCP: d.numeroPNCP || o.numeroPNCP, modalidade: d.modalidade || o.modalidade,
        portal: d.portal || o.portal, uf: d.uf || o.uf, orgao: d.orgao || o.orgao, uasg: d.uasg || o.uasg,
        valor: d.valorEstimado ? 'R$ ' + Number(d.valorEstimado).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : o.valor,
        dataAbertura: d.dataAberturaISO || o.dataAbertura, dataLimite: d.dataLimiteISO || o.dataLimite,
        srp: d.srp || o.srp, link: d.link || o.link,
        dataSessao: novaSessao || o.dataSessao,
      }))
      let avisoGrupos = ''
      if (d.itens?.length) { const g = gruposAoImportar(d); setItens(g.lista); avisoGrupos = g.aviso }
      if (!d.itens?.length && d.diagItens?.length) {
        setErro('Dados carregados, mas o PNCP não devolveu itens. [' + d.diagItens.slice(0, 2).join(' · ') + ']')
      }
      const origem = r.outroPortal ? `Dados extraídos ${d.portal ? 'da ' + d.portal : 'do portal'}${linkArquivos ? ' + PNCP' : ''}` : 'Dados extraídos do PNCP'
      if (linkArquivos) {
        setOk(`${origem} — confira antes de salvar. ${avisoPortal}${avisoSessao}${avisoGrupos} Buscando os arquivos do edital...`)
        buscarEAnexarPNCP(linkArquivos, avisoPortal + avisoSessao)
      } else {
        setOk(`${origem} — confira antes de salvar. ${avisoPortal}${avisoSessao}${avisoGrupos}`)
      }
    } catch (e) { setErro('Erro de conexão: ' + (e && e.message ? e.message : 'desconhecido')) }
    finally { setExtraindo(false) }
  }

  // Depois de extrair os dados, tenta já trazer e anexar os documentos
  // publicados no PNCP sozinho — sem precisar esperar até o Andamento.
  //
  // Antes era uma etapa só, "Buscando...", que cobria a lista E o download de
  // cada arquivo em sequência, sem prazo e sem mostrar nada até o último
  // terminar: com o PNCP lento, a tela parecia travada por minutos. Agora cada
  // etapa tem prazo, cada arquivo aparece (e é anexado) assim que chega, a falha
  // de um não derruba os outros, e dá para parar.
  async function buscarEAnexarPNCP(link, avisoExtra = '') {
    setBuscandoAnexosPNCP(true)
    pararAnexosRef.current = false
    setProgAnexos({ etapa: 'listando', itens: [] })
    const marcar = (i, patch) => setProgAnexos(p => p && ({ ...p, itens: p.itens.map((x, j) => j === i ? { ...x, ...patch } : x) }))
    // avisoExtra: o que a extração mudou e precisa continuar visível (ex.: data da sessão)
    const base = 'Dados extraídos do PNCP — confira antes de salvar.' + (avisoExtra ? ' ' + avisoExtra.trim() : '')

    try {
      // 1) lista de documentos
      let r
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 75000)
      try {
        r = await fetch('/api/licitacoes/arquivos-pncp', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ link }), signal: ctl.signal,
        }).then(x => x.json())
      } catch (e) {
        setOk(`${base} Não consegui listar os documentos (${e.name === 'AbortError' ? 'o PNCP não respondeu em 75 s' : 'falha de conexão'}). Tente de novo em "Extrair arquivos do edital" ou anexe manualmente.`)
        setProgAnexos(null); setBuscandoAnexosPNCP(false)
        return
      } finally { clearTimeout(t) }

      if (!r.sucesso || !r.arquivos?.length) {
        setOk(`${base} Não encontrei documentos para anexar sozinho${r.erro ? ' — ' + r.erro : ''}. Anexe manualmente se precisar.`)
        setProgAnexos(null); setBuscandoAnexosPNCP(false)
        return
      }

      // Edital primeiro: se algo falhar no meio, o mais importante já chegou
      const nomeDe = a => a.nomeArquivo || a.titulo || 'documento'
      // Edital, depois termo de referência, depois o resto
      const ordem = a => {
        const n = (nomeDe(a) + ' ' + (a.tipo || '')).toLowerCase()
        if (/edital/.test(n)) return 0
        if (/termo\s*de\s*refer|\btr\b/.test(n)) return 1
        return 2
      }
      const lista = [...r.arquivos].sort((a, b) => ordem(a) - ordem(b))
      setProgAnexos({ etapa: 'anexando', itens: lista.map(a => ({ nome: nomeDe(a), status: 'espera' })) })

      // 2) um arquivo por vez, cada um aparece e é anexado ao chegar.
      //
      // Buscar de novo (licitação alterada) NÃO pode duplicar anexos. Cada
      // anexo vindo do PNCP guarda o endereço do documento lá (pncpUrl) — é a
      // identidade dele, não o nome:
      //  • mesmo endereço já anexado → pula, sem baixar nada
      //  • anexo antigo sem endereço guardado, mesmo nome → é o mesmo: só
      //    registra o endereço (e acerta o nome, se o tipo foi acrescentado)
      //  • nome igual a um anexo do PNCP, mas endereço diferente → o órgão
      //    publicou uma VERSÃO NOVA: anexa com "(nova versão dd-mm)" e marca a
      //    anterior como "(versão anterior)"
      //  • .zip/.rar: os arquivos de dentro herdam o endereço do compactado; e
      //    o que a licitação já tem não é gravado de novo
      const hojeCurto = () => { const d = new Date(); return String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') }
      const dataCurta = iso => /^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.slice(8, 10) + '-' + iso.slice(5, 7) : hojeCurto()
      let certos = 0, parou = false, pulados = 0
      const novidades = []
      for (let i = 0; i < lista.length; i++) {
        if (pararAnexosRef.current) { parou = true; break }
        const a = lista[i]
        let nome = nomeDe(a)
        const atuais = anexosRef.current

        // a) este documento do PNCP já foi anexado (ele ou o conteúdo do .zip
        //    dele). Exceção: ficou anexado ainda COMPACTADO (não abriu da outra
        //    vez) — aí baixa de novo para abrir e trocar pelo conteúdo
        const doMesmoEndereco = atuais.filter(x => x.pncpUrl && x.pncpUrl === a.url)
        let compactadoFechado = doMesmoEndereco.find(x => ehCompactado(x.nome)) || null
        if (doMesmoEndereco.length && !compactadoFechado) {
          marcar(i, { status: 'ok', erro: 'já estava anexado' }); certos++; pulados++; continue
        }
        // b) anexo antigo (sem endereço guardado) com o mesmo nome — e mesmo
        //    tipo de arquivo: "Edital.zip" não é o mesmo que "Edital.pdf"
        const chaves = [chaveNome(nome), chaveNome(a.nomeOriginal)].filter(Boolean)
        const extDe = n => ((String(n || '').match(/\.([a-z0-9]{2,5})$/i) || [])[1] || '').toLowerCase()
        const extNovo = extDe(nome) || extDe(a.nomeOriginal)
        const mesmoTipo = x => !extNovo || extNovo === extDe(x.nome)
        const iLegado = compactadoFechado ? -1 : atuais.findIndex(x => !x.pncpUrl && mesmoTipo(x) && chaves.includes(chaveNome(x.nome)))
        // .rar/.zip antigo que ficou fechado: não pula, abre agora
        if (iLegado >= 0 && ehCompactado(atuais[iLegado].nome)) compactadoFechado = atuais[iLegado]
        else if (iLegado >= 0) {
          const antigo = atuais[iLegado]
          // "13.pdf" vira "Edital - 13.pdf" na lista: a IA escolhe pelo nome
          const ext = (antigo.nome.match(/\.[a-z0-9]{2,5}$/i) || [''])[0]
          const novoNome = chaveNome(antigo.nome) === chaveNome(nome) ? antigo.nome : nome.replace(/\.[a-z0-9]{2,5}$/i, '') + ext
          setAnexos(l => l.map((x, j) => j === iLegado ? { ...x, nome: novoNome, pncpUrl: a.url } : x))
          marcar(i, { status: 'ok', erro: 'já estava anexado' }); certos++; pulados++; continue
        }
        // c) mesmo nome de um anexo do PNCP, endereço diferente: versão nova
        const anterior = (ehCompactado(nome) || compactadoFechado) ? null : atuais.find(x => x.pncpUrl && !x.versaoAnterior && !x.deCompactado && mesmoTipo(x) &&
          chaves.includes(chaveNome(String(x.nome).replace(/ \(nova versão \d{2}-\d{2}\)/, ''))))
        if (anterior) {
          nome = nome.replace(/(\.[a-z0-9]{2,5})?$/i, m => ` (nova versão ${dataCurta(a.data)})${m}`)
          marcar(i, { nome })
        }

        // d) zip/rar já aberto antes (anexos antigos, sem endereço): não regrava o conteúdo
        const nomesAtuais = atuais.filter(x => !ehCompactado(x.nome)).map(x => x.nome)
        // Coloca o conteúdo do compactado na lista: tira o compactado fechado
        // (se houver) e liga ao endereço do PNCP o que já existia
        const entrarConteudo = (novosBrutos, jaExistiam, nomeComp) => {
          const novos = (novosBrutos || []).map(x => ({ ...x, pncpUrl: a.url, deCompactado: nomeComp }))
          const jaTinha = new Set((jaExistiam || []).map(chaveNome))
          setAnexos(l => {
            const semFechado = compactadoFechado ? l.filter(x => x !== compactadoFechado && !(x.id && x.id === compactadoFechado.id)) : l
            const marcados = semFechado.map(x => !x.pncpUrl && jaTinha.has(chaveNome(x.nome)) ? { ...x, pncpUrl: a.url, deCompactado: nomeComp } : x)
            const todos = [...marcados, ...novos.filter(x => !marcados.some(y => chaveNome(y.nome) === chaveNome(x.nome)))]
            const principalSaiu = compactadoFechado && (f.anexoDriveId === compactadoFechado.id)
            if ((!semFechado.length || principalSaiu) && todos[0]) { set('anexoDriveId', todos[0].id || ''); set('anexoDriveUrl', todos[0].url || '') }
            return todos
          })
          return { novos, jaTinha }
        }
        marcar(i, { status: 'enviando', erro: compactadoFechado ? 'abrindo o compactado que ficou fechado…' : '' })
        try {
          const up = await anexarArquivoPNCP({ url: a.url, nomeArquivo: nome, empresaNome, abrirCompactado: true, ignorarNomes: nomesAtuais })
          // O servidor já abriu o .rar/.zip e gravou o que está dentro
          if (up.sucesso && up.compactado) {
            certos++
            const { novos, jaTinha } = entrarConteudo(up.arquivos, up.jaExistiam, up.nome || nome)
            if (!novos.length) pulados++
            else novidades.push(...novos.map(x => x.nome))
            marcar(i, { status: 'ok', erro: (novos.length
              ? `aberto: ${novos.map(x => x.nome).join(', ')}${jaTinha.size ? ` · ${jaTinha.size} já estavam anexados` : ''}`
              : 'já estava anexado (conteúdo do compactado)') + (up.falhas?.length ? ` · falhou: ${up.falhas.join('; ')}` : '') })
            continue
          }
          if (up.sucesso && ehCompactado(up.nome || nome)) {
            // Edital publicado em .rar/.zip: abre e anexa os arquivos de dentro
            // no lugar do compactado — a IA só lê PDF
            marcar(i, { status: 'enviando', erro: 'abrindo o compactado…' })
            const dz = await descompactarAnexo({ driveFileId: up.id, nome: up.nome || nome, empresaNome, ignorarNomes: nomesAtuais })
            if (dz.sucesso && (dz.arquivos?.length || dz.jaExistiam?.length)) {
              certos++
              const { novos, jaTinha } = entrarConteudo(dz.arquivos, dz.jaExistiam, up.nome || nome)
              if (!novos.length) pulados++
              else novidades.push(...novos.map(x => x.nome))
              marcar(i, { status: 'ok', erro: novos.length
                ? `aberto: ${novos.map(x => x.nome).join(', ')}${jaTinha.size ? ` · ${jaTinha.size} já estavam anexados` : ''}`
                : 'já estava anexado (conteúdo do compactado)' })
              continue
            }
            marcar(i, { status: 'ok', erro: 'anexado compactado — não consegui abrir: ' + (dz.erro || (dz.falhas || []).join(' · ') || up.avisoCompactado || 'erro desconhecido') })
            // o compactado antigo, fechado, sai: fica só a cópia nova
            if (compactadoFechado) setAnexos(l => l.filter(x => x !== compactadoFechado))
          }
          if (up.sucesso) {
            certos++
            if (!ehCompactado(up.nome || nome)) marcar(i, { status: 'ok', erro: [anterior ? 'versão nova publicada no PNCP' : '',
              up.convertido ? 'Word — cópia em PDF anexada para a IA ler' : '', up.avisoWord || ''].filter(Boolean).join(' · ') })
            novidades.push(up.nome || nome)
            // Word: a cópia em PDF entra logo depois do original. Se o arquivo
            // veio pelo Apps Script (o servidor não alcançou o PNCP), a cópia é
            // gerada aqui, a partir do Drive
            let copia = up.convertido ? { ...up.convertido, pncpUrl: a.url } : null
            if (!copia && ehWordNome(up.nome || nome) && up.id) {
              marcar(i, { status: 'enviando', erro: 'gerando a cópia em PDF do Word…' })
              const cv = await converterWordAnexo({ driveFileId: up.id, nome: up.nome || nome, empresaNome })
              if (cv.sucesso && cv.convertidos?.[0]) copia = { ...cv.convertidos[0], pncpUrl: a.url }
              marcar(i, { status: 'ok', erro: copia ? 'Word — cópia em PDF anexada para a IA ler' : `Word — cópia em PDF não gerada (${cv.erro || 'erro'})` })
            }
            setAnexos(l => {
              const novo = { nome: up.nome || nome, url: up.url, id: up.id, pncpUrl: a.url }
              if (anterior) {
                // a nova versão fica no lugar da anterior (é a que a IA lê
                // primeiro); a anterior vai para o fim, identificada
                const iAnt = l.findIndex(x => x.pncpUrl === anterior.pncpUrl)
                const resto = l.filter((x, j) => j !== iAnt)
                const velho = { ...l[iAnt], versaoAnterior: true,
                  nome: String(l[iAnt].nome).replace(/(\.[a-z0-9]{2,5})?$/i, m => ` (versão anterior)${m}`) }
                const todos = [...resto.slice(0, iAnt), novo, ...(copia ? [copia] : []), ...resto.slice(iAnt), velho]
                if (iAnt === 0) { set('anexoDriveId', up.id || ''); set('anexoDriveUrl', up.url || '') }
                return todos
              }
              if (!l.length) { set('anexoDriveId', up.id || ''); set('anexoDriveUrl', up.url || '') }
              return [...l, novo, ...(copia ? [copia] : [])]
            })
          } else {
            marcar(i, { status: 'falhou', erro: up.erro || 'erro desconhecido' })
          }
        } catch (e) {
          marcar(i, { status: 'falhou', erro: e.message })
        }
      }

      setProgAnexos(p => p && ({ ...p, etapa: 'fim' }))
      const falhas = lista.length - certos
      // Edital chegou: procura sozinho os grupos na tabela do TR/edital
      let msgGrupos = ''
      if (certos && itensRef.current.length > 1 && !itensRef.current.some(it => String(it.grupo || '').trim())) {
        setOk(`${base} Procurando os grupos/lotes no edital…`)
        await new Promise(res => setTimeout(res, 300))
        const g = await gruposDoEdital(true)
        if (g.aplicou) msgGrupos = ` ▦ Grupos lidos do edital — ${g.resumo}.${g.faltam ? ` ${g.faltam} item(ns) sem grupo.` : ''} Confira.`
      }
      const resumoBusca = pulados && !novidades.length
        ? `nenhum documento novo no PNCP — os ${pulados} já estavam anexados (nada foi baixado de novo)`
        : `${novidades.length} novo(s) anexado(s)${pulados ? `, ${pulados} já estavam anexados (não baixei de novo)` : ''}`
      setOk((certos
        ? `${base} ${resumoBusca}${parou ? ' (você parou a busca)' : ''}${falhas && !parou ? ` — ${falhas} falharam, veja o motivo abaixo` : ''}.`
        : `${base} Encontrei ${lista.length} documento(s), mas não consegui anexar nenhum${parou ? ' (você parou a busca)' : ''} — veja o motivo abaixo.`) + msgGrupos)
    } catch (e) {
      setOk(`${base} Não consegui buscar os arquivos automaticamente (${e.message}); anexe manualmente se precisar.`)
      setProgAnexos(null)
    }
    setBuscandoAnexosPNCP(false)
  }

  async function onAnexo(e) {
    const arquivos = Array.from(e.target.files || [])
    if (!arquivos.length) return
    const grandes = arquivos.filter(a => a.size > 25 * 1024 * 1024)
    if (grandes.length) { setErro('Arquivo acima de 25 MB: ' + grandes.map(a => a.nome || a.name).join(', ')); return }

    setErro(''); setEnviandoAnexo(true)
    const enviados = []
    for (const file of arquivos) {
      try {
        const base64 = await lerBase64(file)
        const r = await enviarAoGAS({
          action: 'uploadAnexoEdital',
          base64, mimeType: file.type || 'application/pdf', nomeArquivo: file.name, empresaNome,
        })
        if (r.ok) enviados.push({ nome: file.name, url: r.driveFileUrl, id: r.driveFileId })
        else setErro('Falha em ' + file.name + ': ' + (r.erro || 'erro desconhecido'))
      } catch (ex) {
        setErro('Falha em ' + file.name + ': ' + ex.message)
      }
    }
    // .rar/.zip: abre e troca pelos arquivos de dentro
    const avisosZip = []
    for (let k = 0; k < enviados.length; k++) {
      const a = enviados[k]
      if (!ehCompactado(a.nome) || !a.id) continue
      setOk(`📦 Abrindo ${a.nome}…`)
      const dz = await descompactarAnexo({ driveFileId: a.id, nome: a.nome, empresaNome })
      if (dz.sucesso && dz.arquivos?.length) {
        enviados.splice(k, 1, ...dz.arquivos); k += dz.arquivos.length - 1
        avisosZip.push(textoResultado(dz))
      } else {
        avisosZip.push(`⚠️ ${a.nome} ficou anexado compactado — não consegui abrir: ${dz.erro || 'erro desconhecido'}`)
      }
    }
    // Word: gera a cópia em PDF (a IA só lê PDF) e põe logo depois do original
    for (let k = 0; k < enviados.length; k++) {
      const a = enviados[k]
      if (!ehWordNome(a.nome) || !a.id) continue
      setOk(`📝 Gerando a cópia em PDF de ${a.nome}…`)
      const cv = await converterWordAnexo({ driveFileId: a.id, nome: a.nome, empresaNome })
      if (cv.sucesso && cv.convertidos?.length) {
        enviados.splice(k + 1, 0, ...cv.convertidos); k += cv.convertidos.length
        avisosZip.push(`📝 ${a.nome}: cópia em PDF anexada para a IA ler.`)
      } else {
        avisosZip.push(`⚠️ ${a.nome}: não consegui gerar a cópia em PDF (${cv.erro || 'erro desconhecido'}) — a IA não lê Word.`)
      }
    }
    setOk(avisosZip.join(' '))
    if (enviados.length) {
      setAnexos(l => {
        const todos = [...l, ...enviados]
        // mantém o primeiro arquivo também nos campos antigos, por compatibilidade
        set('anexoDriveId', todos[0].id || '')
        set('anexoDriveUrl', todos[0].url || '')
        return todos
      })
    }
    setEnviandoAnexo(false)
    e.target.value = ''
  }

  async function salvar() {
    if (!f.objeto.trim() && !f.numeroEdital.trim()) { setErro('Informe o objeto ou o nº do edital.'); return }
    setErro(''); setSalvando(true)
    try {
      const abertura = inputParaBr(f.dataAbertura)
      const limite = inputParaBr(f.dataLimite)
      // A "data da sessão" (disputa) do Pregão Eletrônico coincide com o
      // encerramento do prazo de propostas (Limite), não com a Abertura —
      // são momentos diferentes: a Abertura só marca quando começa a
      // aceitar propostas, às vezes dias/semanas antes da sessão em si.
      // Só sincroniza quando não houver uma data de sessão ajustada à mão
      // no Andamento (ex: negociaram um novo dia após um adiamento).
      // A data da sessão tem campo próprio no formulário: o que for digitado
      // ali manda. Em branco, vale o encerramento das propostas (é quando a
      // disputa do Pregão acontece) e, na falta dele, a abertura.
      const dataSessaoFinal = inputParaBr(f.dataSessao) || limite || abertura

      const r = await fetch('/api/licitacoes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: lic.id || null, empresa_id: empresaEscolhida, ...f,
          // Mudar o status para Suspensa em Editar = licitação suspensa (vai para a aba
          // Suspensas, se ainda não houve disputa). Mudar de Suspensa para outro status
          // limpa a marca; salvar sem mexer no status não toca nela (undefined é omitido).
          origemSuspensao: f.status !== 'Suspensa' ? '' : (f.semDataRetorno ? 'edicao' : (ed && lic.status === 'Suspensa' ? undefined : 'edicao')),
          // "Sem data definida" só vale enquanto a licitação está suspensa
          semDataRetorno: f.status === 'Suspensa' && f.semDataRetorno ? 'Sim' : '',
          dataAbertura: abertura, dataLimite: limite,
          dataSessao: dataSessaoFinal,
          itensJson: JSON.stringify(itens.filter(it => String(it.descricao || '').trim())),
          anexosJson: JSON.stringify(anexos),
          portal: f.portal === '__outro' ? (novoPortal.trim() || '') : f.portal,
          origem: linkPncp ? 'pncp' : 'manual',
        }),
      }).then(x => x.json())
      if (r.sucesso) {
        // Salvou, mas algum campo não entrou: mantém a janela aberta com o
        // diagnóstico, senão o usuário fecha achando que deu tudo certo
        if (r.aviso) { setErro('⚠️ ' + r.aviso); setSalvando(false); return }
        onSalvo()
      } else setErro(r.erro || 'Erro ao salvar.')
    } catch { setErro('Erro de conexão.') }
    setSalvando(false)
  }

  // O PNCP manda numeroItem, mas nem todo órgão preenche. Quem vier sem número
  // recebe a posição na lista, senão a coluna fica cheia de buracos e a
  // conferência com o edital deixa de funcionar.
  // O PNCP NÃO expõe o lote como campo separado: quando a licitação é por
  // lote, o "item" publicado já é o próprio lote. Por isso o grupo quase sempre
  // volta vazio e precisa ser atribuído aqui. Estes dois atalhos evitam
  // digitar item por item numa licitação de centenas de linhas.
  const loteNaDescricao = txt => {
    const m = String(txt || '').match(/\b(?:lote|grupo)\s*[:nº°\-]*\s*(\d{1,3}|[IVX]{1,5})\b/i)
    return m ? m[1].toUpperCase() : ''
  }

  // Texto curto com a contagem por grupo: "Grupo 1: 25 itens · Grupo 2: 28 itens"
  const resumoGrupos = lista => {
    const cont = {}
    lista.forEach(it => { const g = String(it.grupo || '').trim(); cont[g] = (cont[g] || 0) + 1 })
    const nomes = Object.keys(cont).filter(Boolean)
      .sort((a, b) => (parseInt(a) || 0) - (parseInt(b) || 0) || a.localeCompare(b))
    const partes = nomes.map(g => `Grupo ${g}: ${cont[g]} ${cont[g] === 1 ? 'item' : 'itens'}`)
    if (nomes.length && cont['']) partes.push(`sem grupo: ${cont['']}`)
    return partes.join(' · ')
  }

  // Ao importar: o PNCP não informa o grupo (nem a API de Dados Abertos do
  // Compras.gov.br — lá numeroGrupo vem 0 mesmo em pregão por grupo). Então
  // usa o que estiver escrito na descrição ("Lote 2", "Grupo II"); se não
  // houver, avisa e abre o campo de faixas.
  const gruposAoImportar = d => {
    let lista = numerar(d.itens)
    let aviso = ''
    if (!lista.some(it => String(it.grupo || '').trim())) {
      const pelaDescricao = lista.map(it => ({ ...it, grupo: loteNaDescricao(it.descricao) }))
      if (pelaDescricao.some(it => it.grupo)) { lista = pelaDescricao; aviso = `Grupos lidos da descrição dos itens — ${resumoGrupos(lista)}. Confira.` }
      else aviso = 'O PNCP não informa os grupos: se a licitação for por grupo, clique em "▦ Grupos do portal" e cole a página do portal.'
    }
    return { lista, aviso }
  }

  // "1-25; 26-53" ou "1 a 25, 26 a 53" (faixas pelo nº do item), opcionalmente
  // com nome: "A: 1-10; B: 11-20". Ou só as quantidades, na ordem: "25, 28".
  // Também aceita o texto da página do portal colado inteiro (Ctrl+A, Ctrl+C):
  // "GRUPO 1 | 25 itens", "Lote 2", linhas de item — ver lib/gruposTexto.
  const aplicarFaixa = txt => {
    if (/\b(grupo|lote)\b/i.test(txt || '') && (/\n/.test(txt) || /\bite(m|ns)\b/i.test(txt))) {
      return aplicarGruposLidos(numerar(itens), lerGruposDoTexto(txt))
    }
    const partes = String(txt || '').split(/[;,\n]+/).map(x => x.trim()).filter(Boolean)
    if (!partes.length) return { erro: 'Informe as faixas, ex.: 1-25; 26-53 — ou as quantidades: 25, 28.' }
    const faixas = []
    let porQuantidade = true
    for (let k = 0; k < partes.length; k++) {
      const m = partes[k].match(/^(?:(?:grupo|lote|g)?\s*([\w.]+)\s*[:=]\s*)?(\d+)\s*(?:-|a|até|ate|–)\s*(\d+)$/i)
      if (m) { porQuantidade = false; faixas.push({ nome: m[1] || String(k + 1), de: +m[2], ate: +m[3] }); continue }
      if (/^\d+$/.test(partes[k])) { faixas.push({ nome: String(k + 1), qtd: +partes[k] }); continue }
      return { erro: `Não entendi "${partes[k]}". Use 1-25; 26-53 ou 25, 28.` }
    }
    if (!porQuantidade && faixas.some(f => f.qtd != null)) return { erro: 'Use só faixas (1-25; 26-53) ou só quantidades (25, 28), sem misturar.' }
    const ordenados = numerar(itens)
    let novos
    if (porQuantidade) {
      const total = faixas.reduce((a, f) => a + f.qtd, 0)
      let i = 0
      novos = ordenados.map(it => it)
      faixas.forEach(f => { for (let n = 0; n < f.qtd && i < novos.length; n++, i++) novos[i] = { ...novos[i], grupo: f.nome } })
      const aviso = total !== ordenados.length ? ` Atenção: as quantidades somam ${total} e a licitação tem ${ordenados.length} itens.` : ''
      return { itens: novos, aviso }
    }
    novos = ordenados.map(it => {
      const n = parseInt(it.numero, 10)
      const f = faixas.find(x => n >= Math.min(x.de, x.ate) && n <= Math.max(x.de, x.ate))
      return f ? { ...it, grupo: f.nome } : it
    })
    const fora = novos.filter(it => !faixas.some(x => { const n = parseInt(it.numero, 10); return n >= Math.min(x.de, x.ate) && n <= Math.max(x.de, x.ate) })).length
    return { itens: novos, aviso: fora ? ` ${fora} item(ns) ficaram fora das faixas.` : '' }
  }

  // Lê a tabela de grupos no termo de referência / edital anexados.
  // automatico = rodando sozinho depois de anexar: só aplica se achar 2 ou
  // mais grupos cobrindo quase todos os itens (um "Lote 1" solto num edital
  // que não é por lote não pode virar grupo único e travar a escolha).
  async function gruposDoEdital(automatico) {
    const lista = itensRef.current
    const arquivos = anexosRef.current.filter(x => x.id && /\.pdf$/i.test(x.nome || ''))
    if (lista.length < 2 || !arquivos.length) return { aplicou: false, motivo: arquivos.length ? '' : 'sem PDF anexado' }
    if (lista.some(it => String(it.grupo || '').trim())) return { aplicou: false, motivo: 'já tem grupo' }
    let r
    try {
      r = await fetch('/api/licitacoes/grupos-edital', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          arquivos: arquivos.map(x => ({ id: x.id, nome: x.nome })),
          itens: lista.map(it => ({ numero: it.numero, quantidade: it.quantidade, valorUnitarioRef: it.valorUnitarioRef })),
        }),
      }).then(x => x.json())
    } catch { return { aplicou: false, motivo: 'falha de conexão' } }
    if (!r?.sucesso) return { aplicou: false, motivo: r?.erro || 'erro' }
    const minimo = Math.max(2, Math.ceil(lista.length * 0.9))
    if (r.cobertos < minimo || (automatico && r.grupos.length < 2)) {
      return { aplicou: false, motivo: r.cobertos ? `só achei o grupo de ${r.cobertos} de ${lista.length} itens` : 'o edital não traz tabela por grupo/lote' }
    }
    // Usa a lista mais recente: o usuário pode ter mexido enquanto lia
    const novos = itensRef.current.map(it => {
      const g = r.mapa[String(parseInt(it.numero, 10))]
      return g && !String(it.grupo || '').trim() ? { ...it, grupo: g } : it
    })
    setItens(novos)
    const faltam = (novos || []).filter(it => !String(it.grupo || '').trim()).length
    return { aplicou: true, resumo: resumoGrupos(novos || []), faltam, lidos: r.lidos }
  }

  // Botão "Detectar grupos": 1) descrição dos itens  2) tabela do edital/TR
  // anexado  3) abre o campo para colar a página do portal
  const [detectandoGrupos, setDetectandoGrupos] = useState(false)
  async function detectarGrupos() {
    if (!itens.length) { setErro('Importe ou inclua os itens primeiro.'); return }
    setErro('')
    const pelaDescricao = itens.map(it => { const g = loteNaDescricao(it.descricao); return g ? { ...it, grupo: g } : it })
    if (pelaDescricao.some((it, i) => it.grupo !== itens[i].grupo)) {
      setItens(pelaDescricao)
      setOk(`Grupos lidos da descrição dos itens — ${resumoGrupos(pelaDescricao)}. Confira.`)
      return
    }
    if (itens.some(it => String(it.grupo || '').trim())) {
      setOk('Os itens já têm grupo. Para refazer, limpe a coluna Grupo ou use "▦ Grupos do portal".'); return
    }
    setDetectandoGrupos(true); setOk('📄 Procurando a tabela de grupos no termo de referência / edital anexado… (até 1 min)')
    const r = await gruposDoEdital(false)
    setDetectandoGrupos(false)
    if (r.aplicou) {
      setOk(`Grupos lidos do edital (${(r.lidos || []).join(', ')}) — ${r.resumo}.${r.faltam ? ` ${r.faltam} item(ns) ficaram sem grupo, confira.` : ''} Confira com o portal antes de salvar.`)
      return
    }
    setFaixaAberta(true)
    setOk(`Não consegui tirar os grupos do edital${r.motivo ? ` (${r.motivo})` : ''}. Cole abaixo a página do portal (Ctrl+A, Ctrl+C) ou informe as faixas.`)
  }

  const numerar = lista => lista
    .map((it, i) => ({ ...it, numero: String(it.numero ?? '').trim() || String(i + 1) }))
    .sort((a, b) => (parseInt(a.numero) || 0) - (parseInt(b.numero) || 0))

  const setItem = (i, k, v) => setItens(a => a.map((it, j) => j === i ? { ...it, [k]: v } : it))

  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget) onFechar() }}>
      <div className="modal modal-lg">
        <div className="modal-hdr">
          <div>
            <div className="modal-hdr-sub">LICITAÇÃO</div>
            <div className="modal-hdr-title">{ed ? 'Editar licitação' : 'Incluir licitação'}</div>
          </div>
          <button className="modal-x" onClick={onFechar}>×</button>
        </div>
        <div className="modal-body">
          <div className="pncp-box">
            <label className="mini-lbl" style={{ color: '#1E40AF' }}>🔗 PREENCHIMENTO AUTOMÁTICO — LINK DA LICITAÇÃO (PNCP OU BLL)</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={linkPncp} onChange={e => setLinkPncp(e.target.value)}
                placeholder={f.numeroPNCP ? 'Vazio = usa o nº PNCP ' + f.numeroPNCP : 'https://pncp.gov.br/app/editais/...'} />
              <button className="iBtn iBtn-up" style={{ flexShrink: 0, height: 36 }} onClick={extrair} disabled={extraindo}>
                {extraindo ? '...' : '🔍 Extrair'}
              </button>
            </div>
            {ok && <div style={{ marginTop: 8, fontSize: 12.5, color: '#166534', fontWeight: 600 }}>✅ {ok}</div>}
            {erro && <div className="l-err" style={{ marginTop: 8 }}>{erro}</div>}
          </div>

          <div className="form-sub">
            <label>EMPRESA QUE VAI PARTICIPAR</label>
            <select value={empresaEscolhida} onChange={e => setEmpresaEscolhida(e.target.value)}>
              <option value="">Selecione a empresa...</option>
              {opcoesEmpresa.map(e => <option key={e.id} value={e.id}>{e.nome}</option>)}
            </select>
            {ed && String(empresaEscolhida) !== String(lic.empresa_id || '') && (
              <p className="dica-menus" style={{ margin: '4px 0 0', color: '#B45309' }}>
                ⚠️ Ao salvar, esta licitação sai de <strong>{lic.empresa_nome}</strong> e passa para a empresa escolhida acima.
              </p>
            )}
          </div>

          <div className="form-sub"><label>OBJETO</label><textarea rows={3} value={f.objeto} onChange={e => set('objeto', e.target.value)} /></div>

          <div className="form-grid">
            <div><label className="mini-lbl">Nº DO EDITAL</label><input value={f.numeroEdital} onChange={e => set('numeroEdital', e.target.value)} /></div>
            <div><label className="mini-lbl">MODALIDADE</label>
              <select value={f.modalidade} onChange={e => set('modalidade', e.target.value)}>
                <option value="">Selecione</option>{MODAL_NOMES.map(m => <option key={m}>{m}</option>)}
              </select>
            </div>
            <div><label className="mini-lbl">PLATAFORMA DA DISPUTA</label>
              <select value={portais.some(p => p.nome === f.portal) || !f.portal ? f.portal : '__outro'}
                onChange={e => { if (e.target.value === '__outro') { setNovoPortal(f.portal || ''); set('portal', '__outro') } else set('portal', e.target.value) }}>
                <option value="">Selecione...</option>
                {portais.map(p => <option key={p.id} value={p.nome}>{p.nome}</option>)}
                <option value="__outro">+ Outra plataforma...</option>
              </select>
              {(f.portal === '__outro' || (f.portal && !portais.some(p => p.nome === f.portal))) && (
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <input value={novoPortal} onChange={e => setNovoPortal(e.target.value)} placeholder="Nome da plataforma" />
                  <button className="iBtn" style={{ flexShrink: 0 }} onClick={async () => {
                    const nome = novoPortal.trim()
                    if (!nome) return
                    await fetch('/api/portais', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome }) })
                    const r = await fetch('/api/portais').then(x => x.json())
                    if (r.sucesso) setPortais(r.portais)
                    set('portal', nome); setNovoPortal('')
                  }}>Salvar</button>
                </div>
              )}
            </div>
            <div><label className="mini-lbl">UF</label>
              <select value={f.uf} onChange={e => set('uf', e.target.value)}>
                <option value="">Selecione</option>{UFS.map(u => <option key={u}>{u}</option>)}
              </select>
            </div>
            <div><label className="mini-lbl">ÓRGÃO</label><input value={f.orgao} onChange={e => set('orgao', e.target.value)} /></div>
            <div><label className="mini-lbl">UASG</label><input value={f.uasg} onChange={e => set('uasg', e.target.value)} placeholder="Código da UASG" /></div>
            <div><label className="mini-lbl">VALOR ESTIMADO</label><input value={f.valor} onChange={e => set('valor', e.target.value)} placeholder="R$ 0,00" /></div>
            <div><label className="mini-lbl">ABERTURA DAS PROPOSTAS</label><input type="datetime-local" value={f.dataAbertura} onChange={e => set('dataAbertura', e.target.value)} /></div>
            <div><label className="mini-lbl">LIMITE DA PROPOSTA</label><input type="datetime-local" value={f.dataLimite} onChange={e => set('dataLimite', e.target.value)} /></div>
            <div><label className="mini-lbl">DATA DA SESSÃO</label>
              <input type="datetime-local" value={f.dataSessao} onChange={e => set('dataSessao', e.target.value)} />
              <p className="dica-menus" style={{ margin: '2px 0 0' }}>Em branco, usa o limite da proposta</p>
            </div>
            <div><label className="mini-lbl">SRP</label>
              <select value={f.srp} onChange={e => set('srp', e.target.value)}><option>Não</option><option>Sim</option></select>
            </div>
            <div><label className="mini-lbl">STATUS</label>
              <select value={f.status} onChange={e => set('status', e.target.value)}>{STATUS_LIC.map(x => <option key={x.id} value={x.id}>{x.nome}</option>)}</select>
              {f.status === 'Suspensa' && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 6, fontSize: 12.5, color: '#374151', cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!f.semDataRetorno} onChange={e => set('semDataRetorno', e.target.checked)} style={{ marginTop: 3 }} />
                  <span>Sem data definida para o retorno — fica em <strong>Suspensas</strong> e sai da agenda e dos avisos de sessão</span>
                </label>
              )}
            </div>
          </div>

          <div className="form-sub"><label>LINK DO EDITAL</label><input value={f.link} onChange={e => set('link', e.target.value)} /></div>
          <p className="dica-menus" style={{ marginTop: -6 }}>
            📎 Depois de "Extrair", os documentos publicados no PNCP são buscados e anexados aqui automaticamente. Você também pode chamar a busca de novo pelo botão abaixo, ou anexar o arquivo você mesmo.
          </p>

          <div className="form-sub">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ margin: 0 }}>📎 ARQUIVOS (edital, termo de referência, anexos...)</label>
              {/* Mesmo botão da fase Em análise, disponível já no cadastro: dá
                  para trazer o edital do PNCP ou subir o arquivo manualmente. */}
              <button className="iBtn iBtn-up" disabled={buscandoAnexosPNCP}
                onClick={() => {
                  const ref = refSoPNCP()
                  if (!ref) { setErro('Cole o link do PNCP acima (ou preencha o nº PNCP) para buscar os arquivos.'); return }
                  if (!ehRefPncp(ref)) { setErro('Os arquivos vêm do PNCP: clique em "🔍 Extrair" para eu achar esta licitação no PNCP (no portal eles ficam atrás de captcha).'); return }
                  setErro(''); buscarEAnexarPNCP(ref)
                }}>
                {buscandoAnexosPNCP ? 'Buscando...' : '📎 Extrair arquivos do edital'}
              </button>
              {buscandoAnexosPNCP && progAnexos?.etapa === 'anexando' && (
                <button className="iBtn iBtn-del" onClick={() => { pararAnexosRef.current = true }}>Parar</button>
              )}
            </div>
            {progAnexos && (
              <div style={{ background: '#F8FAFC', borderRadius: 8, padding: '8px 10px', margin: '0 0 8px', fontSize: 12 }}>
                {progAnexos.etapa === 'listando' && <div>🔎 Consultando a lista de documentos no PNCP… (pode levar até 1 minuto)</div>}
                {progAnexos.itens.map((x, i) => (
                  <div key={i} style={{ padding: '2px 0', color: x.status === 'falhou' ? '#B45309' : '#2E2D2F' }}>
                    {{ espera: '⏳', enviando: '⬆️', ok: '✅', falhou: '❌' }[x.status]} {x.nome}
                    {x.status === 'enviando' && <span style={{ color: '#64748B' }}> — baixando do PNCP e gravando no Drive…</span>}
                    {x.erro && <span style={{ color: x.status === 'falhou' ? '#B45309' : '#64748B' }}> — {x.erro}</span>}
                  </div>
                ))}
                {progAnexos.etapa === 'fim' && (
                  <button className="iBtn" style={{ marginTop: 6 }} onClick={() => setProgAnexos(null)}>ocultar</button>
                )}
              </div>
            )}
            {anexos.map((a, i) => (
              <div className="anexo-item" key={i}>
                <a href={a.url} target="_blank" rel="noreferrer">📄 {a.nome}</a>
                <button className="iBtn iBtn-del" onClick={() => setAnexos(l => l.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
            <label className={'uz' + (enviandoAnexo ? ' uploading' : anexos.length ? ' success' : '')} style={{ padding: 16 }}>
              <input type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.zip,.rar,image/*" multiple onChange={onAnexo} disabled={enviandoAnexo} style={{ display: 'none' }} />
              {enviandoAnexo
                ? 'Enviando ao Drive...'
                : anexos.length
                  ? '➕ Adicionar mais arquivos'
                  : '📄 Clique para anexar (pode selecionar vários, até 25 MB cada)'}
            </label>
          </div>

          <div className="form-sub">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
              <label style={{ margin: 0 }}>ITENS DA LICITAÇÃO {itens.length > 0 && <span style={{ fontWeight: 400, color: '#94A3B8' }}>({itens.length})</span>}</label>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                {itens.length > 3 && (
                  <input placeholder="🔍 Buscar item..." value={buscaItemLic} onChange={e => setBuscaItemLic(e.target.value)}
                    style={{ width: 160, padding: '6px 10px', fontSize: 12 }} />
                )}
                <input placeholder="Grupo/lote (opcional)" value={grupoAtual} onChange={e => setGrupoAtual(e.target.value)}
                  style={{ width: 150, padding: '6px 10px', fontSize: 12 }}
                  title="Preenchido nos próximos itens adicionados; use os botões ao lado para aplicar aos que já existem" />
                {grupoAtual.trim() && (
                  <button className="iBtn" title="Aplica o grupo digitado a todos os itens que estão aparecendo agora"
                    onClick={() => setItens(a => a.map(it =>
                      (!buscaItemLic || String(it.descricao || '').toLowerCase().includes(buscaItemLic.toLowerCase()))
                        ? { ...it, grupo: grupoAtual.trim() } : it))}>
                    aplicar a {itens.filter(it => !buscaItemLic || String(it.descricao || '').toLowerCase().includes(buscaItemLic.toLowerCase())).length} item(ns)
                  </button>
                )}
                <button className="iBtn" onClick={detectarGrupos} disabled={!itens.length || detectandoGrupos}
                  title="Procura os grupos na descrição dos itens e na tabela do termo de referência / edital anexado">
                  {detectandoGrupos ? 'Lendo o edital...' : '🔎 Detectar grupos'}
                </button>
                <button className="iBtn" onClick={() => setFaixaAberta(v => !v)} disabled={!itens.length}
                  title="Define o grupo por faixa de itens (1-25; 26-53) ou por quantidade (25, 28)">
                  ▦ Grupos do portal
                </button>
                <button className="iBtn" onClick={importarItens} disabled={buscandoItens}>
                  {buscandoItens ? 'Importando...' : '⬇ Importar do PNCP'}
                </button>
                <button className="iBtn" onClick={() => setItens(a => [...a, {
                  numero: String(a.reduce((m, x) => Math.max(m, parseInt(x.numero) || 0), 0) + 1),
                  grupo: grupoAtual, descricao: '', quantidade: '', unidade: 'UN', valorUnitarioRef: '',
                }])}>+ Item</button>
              </div>
            </div>
            {faixaAberta && itens.length > 0 && (
              <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 8, padding: '8px 10px', marginBottom: 8, fontSize: 12 }}>
                <div style={{ color: '#475569', marginBottom: 6, lineHeight: 1.5 }}>
                  <strong>Jeito mais rápido:</strong> abra a licitação no portal
                  {f.link && /^https?:/i.test(f.link) && <> (<a href={f.link} target="_blank" rel="noreferrer">abrir</a>)</>},
                  aperte <strong>Ctrl+A</strong> e <strong>Ctrl+C</strong> e cole aqui — a plataforma lê “GRUPO 1 | 25 itens” sozinha.
                  Ou digite as faixas pelo nº do item (<strong>1-25; 26-53</strong>) ou só as quantidades, na ordem (<strong>25, 28</strong>).
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                  <textarea value={faixaTxt} onChange={e => setFaixaTxt(e.target.value)} rows={2}
                    placeholder="Cole aqui a página do portal   ·   ou 1-25; 26-53   ·   ou 25, 28"
                    style={{ flex: 1, padding: '6px 10px', fontSize: 12, resize: 'vertical' }}
                    onPaste={e => {
                      // Colou a página inteira: aplica na hora, sem precisar clicar
                      const txt = e.clipboardData?.getData('text') || ''
                      const lidos = lerGruposDoTexto(txt)
                      if (!lidos.length) return
                      e.preventDefault()
                      const r = aplicarGruposLidos(numerar(itens), lidos)
                      if (r.erro) { setErro(r.erro); return }
                      setErro(''); setItens(r.itens); setFaixaAberta(false); setFaixaTxt('')
                      setOk(`Grupos lidos da página do portal — ${resumoGrupos(r.itens)}.${r.aviso || ''}`)
                    }} />
                  <button className="iBtn iBtn-up" onClick={() => {
                    const r = aplicarFaixa(faixaTxt)
                    if (r.erro) { setErro(r.erro); return }
                    setErro(''); setItens(r.itens); setFaixaAberta(false); setFaixaTxt('')
                    setOk(`Grupos aplicados — ${resumoGrupos(r.itens)}.${r.aviso || ''}`)
                  }}>Aplicar</button>
                  <button className="iBtn" onClick={() => setFaixaAberta(false)}>Fechar</button>
                </div>
              </div>
            )}
            {itens.length > 0 && resumoGrupos(itens) && (
              <div style={{ fontSize: 12, color: '#145653', margin: '0 0 6px' }}>▦ {resumoGrupos(itens)}</div>
            )}
            {itens.length === 0 && <div style={{ fontSize: 12, color: '#94A3B8', padding: 8, textAlign: 'center', background: '#F8FAFC', borderRadius: 8 }}>Nenhum item. Em licitações por grupo, preencha "Grupo/lote" acima antes de adicionar os itens daquele grupo.</div>}
            {itens.length > 0 && (
              <div className="item-row-lic item-row-lic-hdr">
                <span>Nº</span><span>Grupo</span><span>Descrição</span><span>Qtd</span><span>UN</span><span>Vl. unit.</span><span></span>
              </div>
            )}
            {itens.map((it, i) => (!buscaItemLic || String(it.descricao || '').toLowerCase().includes(buscaItemLic.toLowerCase())) && (
              <div className="item-row-lic" key={i}>
                <input placeholder="Nº" value={it.numero ?? ''} onChange={e => setItem(i, 'numero', e.target.value)} />
                <input placeholder="Grupo" value={it.grupo || ''} onChange={e => setItem(i, 'grupo', e.target.value)} />
                <input placeholder="Descrição" value={it.descricao || ''} onChange={e => setItem(i, 'descricao', e.target.value)} />
                <input placeholder="Qtd" type="number" value={it.quantidade || ''} onChange={e => setItem(i, 'quantidade', e.target.value)} />
                <input placeholder="UN" value={it.unidade || ''} onChange={e => setItem(i, 'unidade', e.target.value)} />
                <input placeholder="Vl. unit." type="number" step="0.01" value={it.valorUnitarioRef || ''} onChange={e => setItem(i, 'valorUnitarioRef', e.target.value)} />
                <button className="iBtn iBtn-del" onClick={() => setItens(a => a.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
          </div>

          {erro && <div className="l-err" style={{ marginTop: 12 }}>{erro}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onFechar}>Cancelar</button>
          <button className="btn-primary" style={{ marginTop: 0 }} onClick={salvar} disabled={salvando}>
            {salvando ? 'Salvando...' : 'Salvar licitação'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function LicitacoesPage() {
  return (
    <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: '#64748B' }}>Carregando...</div>}>
      <LicitacoesConteudo />
    </Suspense>
  )
}
