'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useApp } from '@/lib/AppContext'
import { MODALIDADES, UFS } from '@/lib/pncpComum'
import { buscarNoNavegador, buscarItensNoNavegador } from '@/lib/pncpBrowser'
import { listaDe, vazio } from '@/lib/perfilBusca'
import { avaliarOportunidade, marcarPlataforma, pontuacaoFinal } from '@/lib/cruzamento'
import { MOTIVOS_NAO_PARTICIPACAO } from '@/lib/resultado'
import CardOportunidade, { diasAte } from '@/components/CardOportunidade'

const ORIGEM_EXEC = { cron: 'automática das 07h30', manual: 'manual (Cruzar agora)', alerta: 'pelo alerta das 08h' }
const dataHora = iso => {
  const d = new Date(iso)
  return isNaN(d) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}
const ehHoje = iso => { const d = new Date(iso); return !isNaN(d) && d.toDateString() === new Date().toDateString() }
const indiceVazio = { porPNCP: {}, porUasg: {}, porOrgao: {} }

export default function OportunidadesPage() {
  const { usuario, empresaAtual, empresas } = useApp()
  const perfilUsuario = String(usuario?.perfil || '').toLowerCase()
  const somenteConsulta = perfilUsuario === 'empresa'

  const [perfis, setPerfis] = useState({})
  const [f, setF] = useState({ ...vazio, dias: 3 })
  const [salvos, setSalvos] = useState({})
  const [res, setRes] = useState(null)
  const [buscando, setBuscando] = useState(false)
  const [etapa, setEtapa] = useState('')
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')
  const [diag, setDiag] = useState([])
  const [ordem, setOrdem] = useState('relevancia')
  const [buscaDirigida, setBuscaDirigida] = useState(false)
  const [verificandoCat, setVerificandoCat] = useState(false)
  const [filtrosAbertos, setFiltrosAbertos] = useState(true)
  const [descartando, setDescartando] = useState(null)
  const [msgPerfil, setMsgPerfil] = useState('')

  // Cruzamento
  const [vista, setVista] = useState('cruzamento')        // 'cruzamento' | 'busca'
  const [ctx, setCtx] = useState(null)                    // { historico, indice } da empresa
  const [itensVerif, setItensVerif] = useState({})        // numeroPNCP -> itens (busca manual)
  const [conferindo, setConferindo] = useState('')
  const [soAderentes, setSoAderentes] = useState(true)
  const [cruz, setCruz] = useState(null)                  // { oportunidades, ultimaExecucao }
  const [carregandoCruz, setCarregandoCruz] = useState(false)
  const [cruzando, setCruzando] = useState(false)
  const [diasCruzar, setDiasCruzar] = useState(1)
  const [verEncerradas, setVerEncerradas] = useState(false)
  const [ocultarCadastradas, setOcultarCadastradas] = useState(true)
  const [resumoCruz, setResumoCruz] = useState(null)
  const [erroCruz, setErroCruz] = useState('')

  const empresaSel = empresaAtual !== 'todas' ? String(empresaAtual) : null
  const empresaNome = empresaSel ? (empresas.find(e => String(e.id) === empresaSel)?.nome || '') : null

  const carregarPerfis = useCallback(() => {
    fetch('/api/perfil-busca').then(r => r.json())
      .then(r => { if (r.sucesso) setPerfis(r.perfis) }).catch(() => {})
  }, [])
  useEffect(() => { carregarPerfis() }, [carregarPerfis])

  // Ao trocar de empresa, carrega o perfil salvo dela
  useEffect(() => {
    if (!empresaSel) return
    const p = perfis[empresaSel]
    setF(o => ({
      ...o,
      palavrasChave: p?.palavrasChave || '',
      palavrasExcluidas: p?.palavrasExcluidas || '',
      ufs: p?.ufs || o.ufs || 'RJ',
      modalidades: p?.modalidades || o.modalidades || '6,8',
      valorMinimo: p?.valorMinimo || '',
      valorMaximo: p?.valorMaximo || '',
      catmat: p?.catmat || '',
      catser: p?.catser || '',
    }))
  }, [empresaSel, perfis])

  // Histórico de itens da empresa + o que já está na plataforma
  useEffect(() => {
    setCtx(null)
    if (!empresaSel) return
    fetch('/api/oportunidades/contexto?empresaId=' + encodeURIComponent(empresaSel))
      .then(r => r.json()).then(r => { if (r.sucesso) setCtx({ historico: r.historico, indice: r.indice }) })
      .catch(() => {})
  }, [empresaSel])

  const carregarCruzadas = useCallback(() => {
    setCarregandoCruz(true); setErroCruz('')
    const qs = new URLSearchParams()
    if (empresaSel) qs.set('empresaId', empresaSel)
    if (verEncerradas) qs.set('encerradas', '1')
    fetch('/api/oportunidades/cruzadas?' + qs).then(r => r.json())
      .then(r => { if (r.sucesso) setCruz(r); else setErroCruz(r.erro || 'Erro ao carregar o cruzamento.') })
      .catch(e => setErroCruz('Erro de conexão: ' + (e.message || '')))
      .finally(() => setCarregandoCruz(false))
  }, [empresaSel, verEncerradas])
  useEffect(() => { if (vista === 'cruzamento') carregarCruzadas() }, [vista, carregarCruzadas])

  async function cruzarAgora() {
    if (!empresaSel) return
    setCruzando(true); setErroCruz(''); setResumoCruz(null)
    try {
      const r = await fetch('/api/oportunidades/cruzadas', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ empresaId: empresaSel, dias: diasCruzar }),
      }).then(x => x.json())
      if (r.sucesso) { setResumoCruz(r); carregarCruzadas() }
      else setErroCruz(r.erro || 'Erro no cruzamento.')
    } catch (e) { setErroCruz('Erro de conexão: ' + (e.message || '')) }
    setCruzando(false)
  }

  const set = (k, v) => setF(o => ({ ...o, [k]: v }))
  const ufsSel = listaDe(f.ufs)
  const modsSel = listaDe(f.modalidades).map(Number)
  const alternar = (campo, valor) => {
    const atual = listaDe(f[campo])
    const novo = atual.includes(String(valor)) ? atual.filter(x => x !== String(valor)) : [...atual, String(valor)]
    set(campo, novo.join(','))
  }

  async function buscar() {
    setErro(''); setAviso(''); setDiag([]); setBuscando(true); setRes(null); setSalvos({}); setItensVerif({})
    // Busca dirigida: informando a UASG (ou o CNPJ do órgão), o PNCP devolve as
    // contratações daquela unidade, sem varrer estado por estado. Serve para
    // achar licitação cuja disputa acontece em Licitar Digital, Portal de
    // Compras Públicas etc. — a publicação continua sendo no PNCP.
    const dirigida = !!(f.uasg?.trim() || f.cnpjOrgao?.trim() || f.orgaoNome?.trim() || f.portalNome?.trim())
    const consulta = {
      dias: f.dias, ufs: ufsSel, modalidades: modsSel, termo: '',
      uasg: f.uasg?.trim() || '', cnpjOrgao: f.cnpjOrgao?.trim() || '',
    }
    try {
      setEtapa(dirigida ? 'Consultando o PNCP pela unidade...' : 'Consultando o PNCP...')
      // Se a função da Vercel cair (tempo esgotado), volta uma página de erro em
      // texto, não JSON — em vez de mostrar "Unexpected token", busca pelo navegador
      const r = await fetch('/api/oportunidades', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(consulta),
      }).then(async x => {
        const txt = await x.text()
        try { return JSON.parse(txt) } catch {
          return { sucesso: false, limitado: true, diagnostico: [`servidor não concluiu a consulta (HTTP ${x.status})`] }
        }
      })
      if (r.sucesso && r.parcial) setAviso('A consulta demorou e voltou incompleta — alguns estados/modalidades ficaram de fora. Reduza o período ou os estados para ver tudo.')

      let brutos = null
      if (r.sucesso) brutos = r.oportunidades
      else if (r.limitado) {
        setEtapa('O servidor não conseguiu concluir. Buscando pela sua conexão...')
        const b = await buscarNoNavegador(consulta)
        if (b.bloqueioCORS && !b.resultados.length) {
          setErro('O PNCP não respondeu nem pelo servidor nem pelo navegador. Tente um período menor ou menos estados.')
          setDiag([...(r.diagnostico || []), ...(b.diagnostico || [])])
        } else brutos = b.resultados
      } else { setErro(r.erro || 'Erro na busca.'); setDiag(r.diagnostico || []) }

      // Órgão e portal não são filtros da API do PNCP — são aplicados sobre o
      // resultado, comparando sem acento e sem diferença de maiúscula.
      const semAcento = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      const filtrarTexto = lista => {
        const alvoOrgao = semAcento(f.orgaoNome).trim()
        const alvoPortal = semAcento(f.portalNome).trim()
        if (!alvoOrgao && !alvoPortal) return lista
        return lista.filter(o =>
          (!alvoOrgao || semAcento(o.orgao).includes(alvoOrgao)) &&
          (!alvoPortal || semAcento(o.portal + ' ' + o.link).includes(alvoPortal)))
      }
      // O perfil não descarta mais pelo objeto aqui: a avaliação (objeto,
      // itens, CATMAT, histórico) acontece na lista, e "Conferir itens" pode
      // revelar o nosso produto dentro de um edital de objeto genérico.
      if (brutos) { setRes(filtrarTexto(brutos)); setBuscaDirigida(dirigida) }
    } catch (ex) { setErro('Erro de conexão: ' + (ex.message || '')) }
    setBuscando(false); setEtapa('')
  }

  // Busca os itens dos editais da lista (pelo navegador) e reavalia com
  // CATMAT/CATSER, palavras-chave nos itens e histórico da empresa
  async function conferirItens(alvos) {
    const fila = alvos.filter(o => !(o.op.numeroPNCP in itensVerif)).slice(0, 40).map(o => o.op.numeroPNCP)
    if (!fila.length) return
    let feitos = 0, i = 0
    setConferindo(`Conferindo itens: 0/${fila.length}`)
    const trabalhar = async () => {
      while (i < fila.length) {
        const num = fila[i++]
        const itens = await buscarItensNoNavegador(num).catch(() => null)
        // null = o PNCP não respondeu: guarda [] só se veio resposta, para poder tentar de novo
        if (itens !== null) setItensVerif(m => ({ ...m, [num]: itens }))
        setConferindo(`Conferindo itens: ${++feitos}/${fila.length}`)
      }
    }
    await Promise.all([trabalhar(), trabalhar(), trabalhar()])
    setConferindo('')
  }

  async function salvarPerfil() {
    if (!empresaSel) return
    setMsgPerfil('')
    const r = await fetch('/api/perfil-busca', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ empresaId: empresaSel, ...f }),
    }).then(x => x.json())
    setMsgPerfil(r.sucesso ? 'Perfil de busca salvo para ' + empresaNome : (r.erro || 'Erro ao salvar.'))
    if (r.sucesso) carregarPerfis()
    setTimeout(() => setMsgPerfil(''), 4000)
  }

  async function gravar(op, extras) {
    setSalvos(s => ({ ...s, [op.numeroPNCP]: 'salvando' }))
    const r = await fetch('/api/licitacoes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        empresa_id: op.empresaId || empresaSel,
        numeroPNCP: op.numeroPNCP, numeroEdital: op.numeroEdital, objeto: op.objeto,
        orgao: op.orgao, uasg: op.uasg, uf: op.uf, valor: op.valor,
        dataPublicacao: op.dataPublicacao, dataAbertura: op.dataAbertura, dataLimite: op.dataLimite,
        // Sem isso a licitação nascia sem data da sessão e aparecia com "—" na lista
        dataSessao: op.dataLimite || op.dataAbertura || '',
        modalidade: op.modalidade, portal: op.portal, srp: op.srp,
        status: op.status, link: op.link, origem: 'pncp', ...extras,
      }),
    }).then(x => x.json())
    setSalvos(s => ({ ...s, [op.numeroPNCP]: r.sucesso ? (extras?.resultado ? 'descartada' : 'ok') : (r.duplicada ? 'dup' : 'erro') }))
    if (!r.sucesso && !r.duplicada) alert(r.erro || 'Erro ao salvar.')
  }

  const termos = listaDe(f.palavrasChave)
  const historico = ctx?.historico || []
  const temCriterio = termos.length > 0 || listaDe(f.catmat).length > 0 || listaDe(f.catser).length > 0 || historico.length > 0

  const ordenar = (l, pontos) => {
    if (ordem === 'relevancia') l.sort((a, b) => pontos(b) - pontos(a) || b.op.valorNum - a.op.valorNum)
    if (ordem === 'prazo') l.sort((a, b) => (diasAte(a.op.dataLimite) ?? 999) - (diasAte(b.op.dataLimite) ?? 999))
    if (ordem === 'valor') l.sort((a, b) => b.op.valorNum - a.op.valorNum)
    return l
  }

  // Busca manual: cada resultado avaliado contra perfil + histórico + plataforma
  const avaliadas = useMemo(() => {
    if (!res) return []
    return res.map(op => ({
      op,
      av: avaliarOportunidade({ op, perfil: f, historico, itens: op.numeroPNCP in itensVerif ? itensVerif[op.numeroPNCP] : null }),
      plat: marcarPlataforma(op, ctx?.indice || indiceVazio),
    })).filter(o => !o.av.excluida)
  }, [res, f, historico, itensVerif, ctx])

  const lista = useMemo(() => {
    const filtrar = !buscaDirigida && temCriterio && soAderentes
    return ordenar(avaliadas.filter(o => !filtrar || o.av.pontos > 0), o => pontuacaoFinal(o.av, o.plat))
  }, [avaliadas, buscaDirigida, temCriterio, soAderentes, ordem]) // eslint-disable-line react-hooks/exhaustive-deps
  const ocultas = avaliadas.length - lista.length
  const pendentesItens = lista.filter(o => !(o.op.numeroPNCP in itensVerif)).length

  // Cruzamento diário: o que o servidor achou + marcação ao vivo da plataforma
  const listaCruz = useMemo(() => {
    if (!cruz) return []
    const l = cruz.oportunidades.map(o => ({
      op: o,
      av: { motivos: o.motivos, pontos: o.pontos, historico: o.detalhe?.historico || [],
        itensComPalavra: o.detalhe?.itensComPalavra || [], itensVerificados: o.detalhe?.itensVerificados ?? null },
      plat: empresaSel && ctx ? marcarPlataforma(o, ctx.indice) : null,
    })).filter(o => !ocultarCadastradas || (!o.plat?.cadastrada && !['ok', 'descartada', 'dup'].includes(salvos[o.op.numeroPNCP])))
    return ordenar(l, o => o.op.pontos)
  }, [cruz, ctx, empresaSel, ocultarCadastradas, salvos, ordem]) // eslint-disable-line react-hooks/exhaustive-deps

  const nomeEmpresa = id => empresas.find(e => String(e.id) === String(id))?.nome || ''
  const card = o => (
    <CardOportunidade key={(o.op.empresaId || '') + o.op.numeroPNCP}
      op={o.op} av={o.av} plat={o.plat} termos={termos}
      estado={salvos[o.op.numeroPNCP]} somenteConsulta={somenteConsulta}
      podeGravar={!!(o.op.empresaId || empresaSel)}
      empresaNome={!empresaSel && o.op.empresaId ? nomeEmpresa(o.op.empresaId) : ''}
      nova={vista === 'cruzamento' && ehHoje(o.op.encontradaEm)}
      onSalvar={() => gravar(o.op)} onDescartar={() => setDescartando(o.op)} />
  )

  const ult = cruz?.ultimaExecucao
  const nVendidos = historico.filter(h => h.origem !== 'cotou').length

  const totalValor = lista.reduce((s, o) => s + (o.op.valorNum || 0), 0)

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="sec-title">Oportunidades</h2>
          <p className="sec-sub">
            {vista === 'cruzamento'
              ? 'Editais do PNCP cruzados com o perfil, o histórico de itens e o que já está na plataforma'
              : 'Busca no PNCP · ' + (empresaNome ? 'perfil de ' + empresaNome : 'selecione uma empresa para usar o perfil salvo')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="vista-toggle" style={{ marginLeft: 0 }}>
            <button className={vista === 'cruzamento' ? 'on' : ''} onClick={() => setVista('cruzamento')}>🎯 Cruzamento diário</button>
            <button className={vista === 'busca' ? 'on' : ''} onClick={() => setVista('busca')}>🔎 Busca manual</button>
          </div>
          {vista === 'busca' && (
            <button className="filtro-btn" onClick={() => setFiltrosAbertos(a => !a)}>
              {filtrosAbertos ? '▲ Ocultar filtros' : '▼ Mostrar filtros'}
            </button>
          )}
        </div>
      </div>

      {vista === 'cruzamento' && (
        <>
          <div className="cruz-info">
            {ult ? (
              <>
                Última rodada: <strong>{dataHora(ult.inicio)}</strong> ({ORIGEM_EXEC[ult.origem] || ult.origem})
                {' · '}{ult.publicacoes} edital(is) abertos analisados · itens conferidos em {ult.itensConsultados}
                {' · '}<strong>{ult.novas}</strong> nova(s) oportunidade(s)
                {ult.diagnostico && (
                  <details style={{ marginTop: 4 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 11.5, color: '#64748B' }}>detalhes da rodada</summary>
                    <ul style={{ margin: '4px 0 0 16px', fontSize: 11.5, color: '#64748B' }}>
                      {String(ult.diagnostico).split(' | ').map((d, i) => <li key={i}>{d}</li>)}
                    </ul>
                  </details>
                )}
              </>
            ) : 'O cruzamento ainda não rodou. Ele roda sozinho todo dia às 07h30 — ou clique em "Cruzar agora".'}
            {empresaSel && ctx && (
              <div style={{ marginTop: 6, color: '#475569' }}>
                Cruzando para <strong>{empresaNome}</strong>: {termos.length} palavra(s)-chave
                {' · '}{listaDe(f.catmat).length + listaDe(f.catser).length} código(s) CATMAT/CATSER
                {' · '}histórico de {historico.length} item(ns) ({nVendidos} vendido(s)/em ata, {historico.length - nVendidos} cotado(s))
                {' · '}estados {f.ufs || 'RJ'}
                {!termos.length && !historico.length && !listaDe(f.catmat).length && !listaDe(f.catser).length && (
                  <div style={{ color: '#B45309', fontWeight: 700, marginTop: 4 }}>
                    ⚠️ Esta empresa não tem perfil nem histórico de itens — o cruzamento não tem com o que comparar.
                    Cadastre palavras-chave em “Busca manual” e salve como perfil.
                  </div>
                )}
              </div>
            )}
            {!empresaSel && <div style={{ marginTop: 6, color: '#475569' }}>Mostrando todas as empresas. Selecione uma na barra lateral para ver as marcações da plataforma e cruzar agora.</div>}
          </div>

          <div className="barra-res">
            <div>
              <strong>{listaCruz.length}</strong> oportunidade{listaCruz.length !== 1 ? 's' : ''}
              {carregandoCruz && <span style={{ color: '#94A3B8' }}> · carregando...</span>}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <label style={{ fontSize: 12, display: 'flex', gap: 4, alignItems: 'center' }}>
                <input type="checkbox" checked={ocultarCadastradas} onChange={e => setOcultarCadastradas(e.target.checked)} />
                ocultar já cadastradas
              </label>
              <label style={{ fontSize: 12, display: 'flex', gap: 4, alignItems: 'center' }}>
                <input type="checkbox" checked={verEncerradas} onChange={e => setVerEncerradas(e.target.checked)} />
                incluir prazo encerrado
              </label>
              <select className="ordem-sel" value={ordem} onChange={e => setOrdem(e.target.value)}>
                <option value="relevancia">Mais aderentes</option>
                <option value="prazo">Prazo mais próximo</option>
                <option value="valor">Maior valor</option>
              </select>
              {!somenteConsulta && empresaSel && (
                <>
                  <select className="ordem-sel" value={diasCruzar} onChange={e => setDiasCruzar(Number(e.target.value))} disabled={cruzando}>
                    {[1, 2, 3, 5, 7].map(d => <option key={d} value={d}>publicados em {d} dia{d > 1 ? 's' : ''}</option>)}
                  </select>
                  <button className="iBtn iBtn-up" onClick={cruzarAgora} disabled={cruzando}>
                    {cruzando ? 'Cruzando... (pode levar 1–3 min)' : '🔄 Cruzar agora'}
                  </button>
                </>
              )}
            </div>
          </div>

          {erroCruz && <div className="l-err" style={{ marginTop: 10 }}><strong>{erroCruz}</strong></div>}
          {resumoCruz && (
            <div className="aviso-box" style={{ marginTop: 10 }}>
              Cruzamento concluído: {resumoCruz.publicacoes} edital(is) abertos analisados, itens conferidos em {resumoCruz.itensConsultados},
              {' '}<strong>{resumoCruz.novas}</strong> oportunidade(s) nova(s).
              {resumoCruz.diagnosticoLista?.length > 0 && (
                <ul style={{ margin: '6px 0 0 16px', fontSize: 11.5 }}>{resumoCruz.diagnosticoLista.map((d, i) => <li key={i}>{d}</li>)}</ul>
              )}
            </div>
          )}

          {cruz && !listaCruz.length && !carregandoCruz && (
            <div className="aviso-box" style={{ marginTop: 10 }}>
              Nenhuma oportunidade cruzada {ocultarCadastradas ? 'pendente ' : ''}no momento.
              {empresaSel ? ' Rode “Cruzar agora” com um período maior, ou revise o perfil na Busca manual.' : ''}
            </div>
          )}
          {listaCruz.map(card)}
        </>
      )}

      {vista === 'busca' && (<>
      {filtrosAbertos && (
        <div className="form-card">
          <div className="filtro-linha">
            <div style={{ minWidth: 150 }}>
              <label className="mini-lbl">PERÍODO</label>
              <select value={f.dias} onChange={e => set('dias', Number(e.target.value))}>
                {[1, 3, 7, 15, 30].map(d => <option key={d} value={d}>Últimos {d} dia{d > 1 ? 's' : ''}</option>)}
              </select>
            </div>
            <div style={{ flex: 1, minWidth: 220 }}>
              <label className="mini-lbl">PALAVRAS-CHAVE (vírgula)</label>
              <input value={f.palavrasChave} onChange={e => set('palavrasChave', e.target.value)}
                placeholder="barra de apoio, piso tátil, corrimão" />
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <label className="mini-lbl">EXCLUIR SE CONTIVER</label>
              <input value={f.palavrasExcluidas} onChange={e => set('palavrasExcluidas', e.target.value)}
                placeholder="locação, manutenção, mão de obra" />
            </div>
          </div>

          <div className="filtro-linha" style={{ marginTop: 10 }}>
            <div style={{ minWidth: 140 }}>
              <label className="mini-lbl">VALOR MÍNIMO (R$)</label>
              <input type="number" value={f.valorMinimo} onChange={e => set('valorMinimo', e.target.value)} placeholder="0" />
            </div>
            <div style={{ minWidth: 140 }}>
              <label className="mini-lbl">VALOR MÁXIMO (R$)</label>
              <input type="number" value={f.valorMaximo} onChange={e => set('valorMaximo', e.target.value)} placeholder="sem limite" />
            </div>
            <div style={{ minWidth: 160 }}>
              <label className="mini-lbl">CATMAT (materiais)</label>
              <input value={f.catmat} onChange={e => set('catmat', e.target.value)} placeholder="150123, 267890" />
            </div>
            <div style={{ minWidth: 160 }}>
              <label className="mini-lbl">CATSER (serviços)</label>
              <input value={f.catser} onChange={e => set('catser', e.target.value)} placeholder="17278" />
            </div>
          </div>

          {/* Busca dirigida — para achar um edital específico de qualquer portal */}
          <div className="filtro-linha" style={{ marginTop: 10 }}>
            <div style={{ minWidth: 160 }}>
              <label className="mini-lbl">UASG / UNIDADE</label>
              <input value={f.uasg} onChange={e => set('uasg', e.target.value)} placeholder="Ex: 925998" />
            </div>
            <div style={{ minWidth: 190 }}>
              <label className="mini-lbl">CNPJ DO ÓRGÃO</label>
              <input value={f.cnpjOrgao} onChange={e => set('cnpjOrgao', e.target.value)} placeholder="Só números" />
            </div>
            <div style={{ flex: 1, minWidth: 180 }}>
              <label className="mini-lbl">ÓRGÃO (nome contém)</label>
              <input value={f.orgaoNome} onChange={e => set('orgaoNome', e.target.value)}
                placeholder="Ex: marinha, prefeitura de niterói" />
            </div>
            <div style={{ minWidth: 170 }}>
              <label className="mini-lbl">PORTAL DA DISPUTA</label>
              <input value={f.portalNome} onChange={e => set('portalNome', e.target.value)}
                placeholder="Ex: licitar, compraspublicas, bll" />
            </div>
          </div>
          <p className="dica-menus" style={{ marginTop: 6 }}>
            UASG e CNPJ vão direto na unidade dentro do PNCP, em qualquer estado e sem filtrar por
            palavra-chave — é assim que se acha um edital cuja disputa acontece no Licitar Digital ou
            no Portal de Compras Públicas. Órgão e portal são peneirados depois, sobre o que voltou,
            então continuam dependendo do estado e do período escolhidos abaixo.
          </p>

          <div className="form-sub">
            <label>MODALIDADES</label>
            <div className="chip-group">
              {MODALIDADES.map(m => (
                <button key={m.cod} className={'chip-opt' + (modsSel.includes(m.cod) ? ' on' : '')}
                  onClick={() => alternar('modalidades', m.cod)}>{m.nome}</button>
              ))}
            </div>
          </div>

          <div className="form-sub">
            <label>ESTADOS ({ufsSel.length})</label>
            <div className="chip-group">
              <button className="chip-opt chip-uf" onClick={() => set('ufs', ufsSel.length === UFS.length ? 'RJ' : UFS.join(','))}>
                {ufsSel.length === UFS.length ? 'limpar' : 'todos'}
              </button>
              {UFS.map(u => (
                <button key={u} className={'chip-opt chip-uf' + (ufsSel.includes(u) ? ' on' : '')}
                  onClick={() => alternar('ufs', u)}>{u}</button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
            <button className="btn-primary" style={{ marginTop: 0 }} onClick={buscar}
              disabled={buscando || !modsSel.length || (!ufsSel.length && !f.uasg?.trim() && !f.cnpjOrgao?.trim())}>
              {buscando ? 'Consultando...' : '🔎 Buscar'}
            </button>
            {empresaSel && !somenteConsulta && (
              <button className="iBtn" onClick={salvarPerfil}>💾 Salvar como perfil de {empresaNome}</button>
            )}
            {msgPerfil && <span style={{ fontSize: 12, color: '#166534', fontWeight: 600 }}>{msgPerfil}</span>}
          </div>
          {buscando && etapa && <div style={{ marginTop: 10, fontSize: 12.5, color: '#1E40AF' }}>{etapa}</div>}
        </div>
      )}

      {aviso && <div className="aviso-box" style={{ marginTop: 14 }}>⚠️ {aviso}</div>}
      {erro && (
        <div className="l-err" style={{ marginTop: 14 }}>
          <strong>{erro}</strong>
          {diag.length > 0 && <ul style={{ margin: '8px 0 0 16px', fontSize: 11.5 }}>{diag.map((d, i) => <li key={i}>{d}</li>)}</ul>}
        </div>
      )}

      {res && (
        <>
          <div className="barra-res">
            <div>
              <strong>{lista.length}</strong> oportunidade{lista.length !== 1 ? 's' : ''}
              {totalValor > 0 && <> · R$ {totalValor.toLocaleString('pt-BR', { maximumFractionDigits: 0 })} em jogo</>}
              {ocultas > 0 && <span style={{ color: '#94A3B8' }}> · {ocultas} sem aderência pelo objeto (ocultas)</span>}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {!buscaDirigida && temCriterio && (
                <label style={{ fontSize: 12, display: 'flex', gap: 4, alignItems: 'center' }}
                  title="Desmarque para ver também os editais de objeto genérico e conferir os itens deles">
                  <input type="checkbox" checked={soAderentes} onChange={e => setSoAderentes(e.target.checked)} />
                  só com aderência
                </label>
              )}
              {temCriterio && pendentesItens > 0 && (
                <button className="iBtn" onClick={() => conferirItens(lista)} disabled={!!conferindo}
                  title="Abre os itens dos editais da lista e cruza com CATMAT/CATSER, palavras-chave e o histórico da empresa">
                  {conferindo || `🔍 Conferir itens (${Math.min(pendentesItens, 40)})`}
                </button>
              )}
              <select className="ordem-sel" value={ordem} onChange={e => setOrdem(e.target.value)}>
                <option value="relevancia">Mais relevantes</option>
                <option value="prazo">Prazo mais próximo</option>
                <option value="valor">Maior valor</option>
              </select>
            </div>
          </div>

          {ocultas > 0 && soAderentes && (
            <p className="dica-menus" style={{ margin: '6px 0 10px' }}>
              Edital de objeto genérico (“aquisição de material de consumo”) pode ter o nosso produto nos itens:
              desmarque “só com aderência” e use “Conferir itens”.
            </p>
          )}

          {lista.length === 0 && (
            <div className="aviso-box">
              Nenhuma oportunidade com esses filtros. Tente ampliar o período, reduzir palavras-chave ou incluir mais estados.
            </div>
          )}

          {lista.map(card)}
        </>
      )}
      </>)}

      {descartando && (
        <ModalDescarte
          op={descartando}
          onFechar={() => setDescartando(null)}
          onConfirmar={async motivo => {
            await gravar(descartando, { resultado: 'Nao participamos', motivo, participar: 'Não', status: 'Encerrada' })
            setDescartando(null)
          }}
        />
      )}
    </div>
  )
}

function ModalDescarte({ op, onFechar, onConfirmar }) {
  const [motivo, setMotivo] = useState('')
  const [salvando, setSalvando] = useState(false)
  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget) onFechar() }}>
      <div className="modal modal-sm">
        <div className="modal-hdr">
          <div>
            <div className="modal-hdr-sub">DESCARTAR OPORTUNIDADE</div>
            <div className="modal-hdr-title">Por que não vamos disputar?</div>
          </div>
          <button className="modal-x" onClick={onFechar}>×</button>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 12.5, color: '#64748B', marginBottom: 12 }}>
            {String(op.objeto).slice(0, 140)}
          </p>
          <div className="form-sub">
            <label>MOTIVO</label>
            <select value={motivo} onChange={e => setMotivo(e.target.value)}>
              <option value="">Selecione</option>
              {MOTIVOS_NAO_PARTICIPACAO.map(m => <option key={m}>{m}</option>)}
            </select>
          </div>
          <div className="aviso-box" style={{ marginTop: 12 }}>
            A oportunidade fica registrada como analisada e não disputada — e entra automaticamente no relatório mensal do cliente.
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn-ghost" onClick={onFechar}>Cancelar</button>
          <button className="btn-primary" style={{ marginTop: 0 }} disabled={!motivo || salvando}
            onClick={async () => { setSalvando(true); await onConfirmar(motivo) }}>
            {salvando ? 'Registrando...' : 'Registrar descarte'}
          </button>
        </div>
      </div>
    </div>
  )
}
