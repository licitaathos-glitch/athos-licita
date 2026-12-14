'use client'

export const ehCompactado = nome => /\.(rar|zip)$/i.test(String(nome || ''))

// Pede ao servidor para abrir um .rar/.zip que já está no Drive e anexar os
// arquivos de dentro. Com licitacaoId, o servidor já troca o compactado pelos
// arquivos na licitação salva. Nunca lança erro: devolve { sucesso, erro }.
export async function descompactarAnexo({ driveFileId, nome, empresaNome, licitacaoId, ignorarNomes }) {
  const controlador = new AbortController()
  const t = setTimeout(() => controlador.abort(), 70000)
  try {
    const r = await fetch('/api/licitacoes/descompactar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ driveFileId, nome, empresaNome, licitacaoId, ignorarNomes }),
      signal: controlador.signal,
    })
    const texto = await r.text()
    try { return JSON.parse(texto) } catch {
      return { sucesso: false, erro: r.status === 504 ? 'o servidor demorou demais para abrir o arquivo' : 'resposta inesperada do servidor' }
    }
  } catch (e) {
    return { sucesso: false, erro: e.name === 'AbortError' ? 'o servidor não respondeu em 70 s' : 'falha de conexão' }
  } finally {
    clearTimeout(t)
  }
}

// Resumo curto para mostrar na tela
export function textoResultado(r) {
  const n = (r.arquivos || []).length
  const pdfs = (r.arquivos || []).filter(a => /\.pdf$/i.test(a.nome || '')).length
  let s = `📦 Compactado aberto: ${n} arquivo(s) anexado(s)${pdfs ? `, ${pdfs} em PDF` : ''}.`
  if (r.ignorados?.length) s += ` Fora: ${r.ignorados.join(', ')}.`
  if (r.falhas?.length) s += ` Falhas: ${r.falhas.join(' · ')}.`
  return s
}
