'use client'
import { Fragment, useEffect, useMemo, useState } from 'react'

const moeda = n => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const totalItem = it => (Number(it.quantidade) || 0) * (Number(it.valorUnitarioRef) || 0)
const bate = (it, busca) => !busca || String(it.descricao || '').toLowerCase().includes(busca.toLowerCase())

// Escolha dos itens na fase Em análise, para licitação por grupo/lote.
//
// No pregão por grupo, a proposta tem de cobrir TODOS os itens do grupo:
// não existe entrar em parte dele. Por isso a marcação é do grupo (uma caixa
// só), cada grupo mostra o valor estimado total e fica recolhido — abre para
// conferir os itens. Itens sem grupo continuam com a marcação individual.
export default function TabelaItensGrupos({ itens, setItens, busca, somenteSelecionados }) {
  const grupos = useMemo(() => {
    const mapa = new Map()
    itens.forEach((it, i) => {
      const g = String(it.grupo || '').trim()
      if (!g) return
      if (!mapa.has(g)) mapa.set(g, [])
      mapa.get(g).push(i)
    })
    return [...mapa.entries()]
      .map(([nome, indices]) => ({ nome, indices }))
      .sort((a, b) => (parseInt(a.nome) || 0) - (parseInt(b.nome) || 0) || a.nome.localeCompare(b.nome))
  }, [itens])
  const soltos = itens.map((it, i) => i).filter(i => !String(itens[i].grupo || '').trim())

  const [abertos, setAbertos] = useState(() => new Set())
  // Buscou algo: abre os grupos onde a busca encontrou item
  useEffect(() => {
    if (!busca) return
    setAbertos(new Set(grupos.filter(g => g.indices.some(i => bate(itens[i], busca))).map(g => g.nome)))
  }, [busca]) // eslint-disable-line react-hooks/exhaustive-deps

  const alternar = nome => setAbertos(s => { const n = new Set(s); n.has(nome) ? n.delete(nome) : n.add(nome); return n })
  const marcarGrupo = (g, valor) => {
    const alvo = new Set(g.indices)
    setItens(a => a.map((it, i) => alvo.has(i) ? { ...it, participar: valor } : it))
  }
  const marcarItem = (i, valor) => setItens(a => a.map((it, j) => j === i ? { ...it, participar: valor } : it))

  const linhaItem = (i, dentroDeGrupo) => {
    const it = itens[i]
    return (
      <tr key={'i' + i} style={{ opacity: it.participar ? 1 : .45, background: dentroDeGrupo ? '#FBFDFC' : undefined }}>
        <td style={{ textAlign: 'center' }}>
          {dentroDeGrupo
            ? <span title="Licitação por grupo: a participação é do grupo inteiro" style={{ color: '#94A3B8' }}>{it.participar ? '✓' : '—'}</span>
            : <input type="checkbox" checked={!!it.participar} onChange={e => marcarItem(i, e.target.checked)} />}
        </td>
        <td style={{ color: '#64748B', fontWeight: 600, textAlign: 'center' }}>{it.numero ?? ''}</td>
        <td style={{ paddingLeft: dentroDeGrupo ? 18 : undefined }}>{it.descricao}</td>
        <td style={{ textAlign: 'center' }}>{it.quantidade}</td>
        <td style={{ textAlign: 'center' }}>{it.unidade}</td>
        <td style={{ textAlign: 'right' }}>
          {it.valorUnitarioRef ? moeda(it.valorUnitarioRef) : <span title="Sem valor estimado registrado neste item">Não informado</span>}
        </td>
        <td style={{ textAlign: 'right', color: '#475569' }}>{it.valorUnitarioRef ? moeda(totalItem(it)) : '—'}</td>
      </tr>
    )
  }

  const todosAbertos = grupos.length > 0 && grupos.every(g => abertos.has(g.nome))

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
        <button className="iBtn" style={{ fontSize: 11.5 }}
          onClick={() => setAbertos(todosAbertos ? new Set() : new Set(grupos.map(g => g.nome)))}>
          {todosAbertos ? '▴ Recolher todos os grupos' : '▾ Expandir todos os grupos'}
        </button>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="tbl-proposta">
          <thead>
            <tr>
              <th style={{ width: 44 }}>Vou</th>
              <th style={{ width: 44 }}>Nº</th>
              <th>Descrição</th>
              <th style={{ width: 70 }}>Qtd</th>
              <th style={{ width: 60 }}>Un</th>
              <th style={{ width: 110 }}>Estimado un.</th>
              <th style={{ width: 120 }}>Estimado total</th>
            </tr>
          </thead>
          <tbody>
            {grupos.map(g => {
              const its = g.indices.map(i => itens[i])
              const marcadosG = its.filter(it => it.participar).length
              const todos = marcadosG === its.length
              const nenhum = marcadosG === 0
              if (somenteSelecionados && nenhum) return null
              const achados = busca ? g.indices.filter(i => bate(itens[i], busca)) : g.indices
              if (busca && !achados.length) return null
              const aberto = abertos.has(g.nome)
              const total = its.reduce((s, it) => s + totalItem(it), 0)
              const semValor = its.filter(it => !Number(it.valorUnitarioRef)).length
              return (
                <Fragment key={'g' + g.nome}>
                  <tr style={{ background: todos ? '#E8F5F1' : '#F1F5F9', borderTop: '2px solid #CBD5E1' }}>
                    <td style={{ textAlign: 'center' }}>
                      <input type="checkbox" checked={todos}
                        ref={el => { if (el) el.indeterminate = !todos && !nenhum }}
                        title="Participar do grupo inteiro (todos os itens)"
                        onChange={e => marcarGrupo(g, e.target.checked)} />
                    </td>
                    <td colSpan={5} style={{ cursor: 'pointer' }} onClick={() => alternar(g.nome)}>
                      <span style={{ display: 'inline-block', width: 16, color: '#145653' }}>{aberto ? '▾' : '▸'}</span>
                      <strong style={{ color: '#145653' }}>Grupo {g.nome}</strong>
                      <span style={{ color: '#64748B', marginLeft: 8, fontSize: 12 }}>
                        {its.length} {its.length === 1 ? 'item' : 'itens'}
                        {busca && achados.length < its.length ? ` · ${achados.length} com "${busca}"` : ''}
                        {!todos && !nenhum ? ` · ⚠️ só ${marcadosG} marcado(s) — no grupo é tudo ou nada` : ''}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: '#145653' }}
                      title={semValor ? `${semValor} item(ns) sem valor estimado — o total está incompleto` : 'Soma de quantidade × valor estimado de todos os itens do grupo'}>
                      {moeda(total)}{semValor ? ' *' : ''}
                    </td>
                  </tr>
                  {aberto && achados.map(i => linhaItem(i, true))}
                </Fragment>
              )
            })}
            {soltos.length > 0 && grupos.length > 0 && (
              <tr><td colSpan={7} style={{ background: '#F8FAFC', fontSize: 12, color: '#64748B', fontWeight: 600 }}>Itens sem grupo</td></tr>
            )}
            {soltos.filter(i => (!somenteSelecionados || itens[i].participar) && bate(itens[i], busca)).map(i => linhaItem(i, false))}
          </tbody>
        </table>
      </div>
    </>
  )
}
