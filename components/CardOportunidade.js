'use client'
import { useState } from 'react'
import { faseDe } from '@/lib/fases'

// Cartão de oportunidade — usado na busca manual e no cruzamento diário.
// op: oportunidade normalizada (pncpComum.normalizar)
// av: resultado de avaliarOportunidade (motivos, itens casados, histórico)
// plat: resultado de marcarPlataforma (cadastrada? descartada? órgão conhecido?)

export const diasAte = dataBR => {
  const m = String(dataBR || '').match(/(\d{2})\/(\d{2})\/(\d{4})/)
  if (!m) return null
  const d = new Date(`${m[3]}-${m[2]}-${m[1]}T23:59:00`)
  const h = new Date(); h.setHours(0, 0, 0, 0)
  return Math.ceil((d - h) / 86400000)
}

const destacar = (texto, termos) => {
  if (!termos?.length) return texto
  const re = new RegExp('(' + termos.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi')
  return String(texto).split(re).map((p, i) =>
    termos.some(t => t.toLowerCase() === p.toLowerCase())
      ? <mark key={i}>{p}</mark> : p)
}

const brl = v => (v || v === 0) && Number(v)
  ? Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : ''

const ROTULO_ORIGEM = { venceu: 'já vendemos', ata: 'temos em ata', cotou: 'já cotamos' }
const ICONE_MOTIVO = { objeto: '🔤', itens: '📦', catalogo: '🏷️', historico: '🕘', 'historico-objeto': '🕘' }

export default function CardOportunidade({
  op, av, plat, termos = [], estado, somenteConsulta, podeGravar, empresaNome, nova,
  onSalvar, onDescartar,
}) {
  const [aberto, setAberto] = useState(false)
  const dd = diasAte(op.dataLimite)
  const urgente = dd !== null && dd <= 3
  const motivos = av?.motivos || []
  const hist = av?.historico || []
  const itensPal = av?.itensComPalavra || []
  const temDetalhe = hist.length > 0 || itensPal.length > 0
  const cad = plat?.cadastrada
  const org = plat?.orgao

  return (
    <div className={'op-card' + (urgente ? ' urgente' : '')}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="op-tags">
          {nova && <span className="tag-nova">NOVA</span>}
          {empresaNome && <span className="tag-emp">{empresaNome}</span>}
          <span className="tag-mod">{op.modalidade}</span>
          {op.srp === 'Sim' && <span className="tag-srp">SRP</span>}
          {motivos.map((m, i) => (
            <span key={i} className={m.tipo === 'historico' || m.tipo === 'historico-objeto' ? 'tag-hist'
              : m.tipo === 'catalogo' ? 'tag-cat' : 'tag-kw'}>
              {ICONE_MOTIVO[m.tipo] || ''} {m.texto}
            </span>
          ))}
          {av?.itensVerificados === 0 && <span className="tag-mod">sem itens publicados</span>}
        </div>
        <div className="op-obj">{destacar(op.objeto, termos)}</div>
        <div className="op-meta">
          {op.orgao}{op.uasg ? ' · UASG ' + op.uasg : ''}{op.municipio ? ' · ' + op.municipio : ''}/{op.uf}
          {op.portal ? ' · ' + op.portal : ''}
        </div>
        <div className="op-linha">
          {op.valor && <span className="op-valor">{op.valor}</span>}
          {dd !== null && (
            <span className={'op-prazo' + (urgente ? ' urg' : '')}>
              {dd < 0 ? 'encerrada' : dd === 0 ? 'encerra hoje' : `${dd} dia${dd > 1 ? 's' : ''} para a proposta`}
            </span>
          )}
          {op.dataLimite && <span style={{ color: '#94A3B8' }}>até {op.dataLimite}</span>}
        </div>

        {(cad || org) && (
          <div className="op-plat">
            {cad && (cad.descartada
              ? <span className="plat-desc">✗ já descartada{cad.motivo ? ': ' + cad.motivo : ''}</span>
              : <span className="plat-cad">✓ já cadastrada · {faseDe(cad.fase)?.nome || cad.fase}</span>)}
            {org && org.total > 0 && (
              <span className="plat-org">
                🏛 {plat.porUasg ? 'esta UASG' : 'este órgão'}: {org.total} licitação(ões) na plataforma
                {org.disputadas ? ` · ${org.disputadas} disputada(s)` : ''}
                {org.ganhas ? ` · ${org.ganhas} vitória(s)` : ''}
              </span>
            )}
          </div>
        )}

        {temDetalhe && (
          <button className="op-det-btn" onClick={() => setAberto(a => !a)}>
            {aberto ? '▲ ocultar itens que bateram' : `▼ ver itens que bateram (${hist.length + itensPal.filter(i => !hist.some(h => String(h.numero) === String(i.numero))).length})`}
          </button>
        )}
        {aberto && (
          <div className="op-det">
            {hist.map((h, i) => (
              <div className="op-det-linha" key={'h' + i}>
                <strong>Item {h.numero}</strong> · {h.descricao}
                {h.valorRef ? <span style={{ color: '#64748B' }}> · estimado {brl(h.valorRef)}</span> : null}
                <div className="op-det-seta">
                  ↳ {ROTULO_ORIGEM[h.hist.origem] || h.hist.origem}: “{h.hist.descricao}”
                  {h.hist.valor ? ` por ${brl(h.hist.valor)}` : ''}
                  {h.hist.ref ? ` · ${h.hist.ref}` : ''}{h.hist.orgao ? ` · ${h.hist.orgao}` : ''}
                </div>
              </div>
            ))}
            {itensPal.filter(i => !hist.some(h => String(h.numero) === String(i.numero))).map((it, i) => (
              <div className="op-det-linha" key={'p' + i}>
                <strong>Item {it.numero}</strong> · {it.descricao}
                <span style={{ color: '#92400E', fontWeight: 700 }}> · {it.palavras.join(', ')}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="op-acoes">
        {op.link && <a href={op.link} target="_blank" rel="noreferrer" className="iBtn">↗ Edital</a>}
        {!somenteConsulta && (
          cad || estado === 'dup' ? <span className="pill pill-gray">já registrada</span>
          : estado === 'ok' ? <span className="pill pill-green">✓ salva</span>
          : estado === 'descartada' ? <span className="pill pill-gray">✓ descartada</span>
          : <>
              <button className="iBtn iBtn-up" disabled={estado === 'salvando' || !podeGravar} onClick={onSalvar}>
                {estado === 'salvando' ? '...' : '+ Licitações'}
              </button>
              <button className="iBtn" disabled={!podeGravar} onClick={onDescartar}>Descartar</button>
            </>
        )}
      </div>
    </div>
  )
}
