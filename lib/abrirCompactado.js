// Abre um .rar/.zip (já em memória) e grava cada arquivo de dentro no Drive.
// Usado por quem baixa o edital do PNCP (abre na hora, sem passar o
// compactado pelo Drive) e pela rota que abre um compactado já anexado.
import { chamarGAS } from '@/lib/gas'
import { descompactar } from '@/lib/descompactar'
import { chaveNome } from '@/lib/chaveNome'
import { ehWord, wordParaPdf, nomeConvertido } from '@/lib/wordParaPdf'

// Devolve { arquivos: [{nome,url,id}], jaExistiam: [nomes], ignorados, falhas, erro? }
export async function abrirEGravar({ bytes, nome, empresaNome, ignorarNomes = [], prazoMs = 40000 }) {
  const fim = Date.now() + prazoMs
  const resta = () => fim - Date.now()
  let conteudo
  try { conteudo = await descompactar(bytes, nome) }
  catch (e) { return { arquivos: [], jaExistiam: [], ignorados: [], falhas: [], erro: e.message } }
  if (!conteudo.arquivos.length) return { arquivos: [], jaExistiam: [], ignorados: conteudo.ignorados, falhas: [], erro: 'está vazio' }

  // O que a licitação já tem não sobe de novo
  const ignorar = new Set((ignorarNomes || []).map(chaveNome).filter(Boolean))
  const jaExistiam = []
  const lista = conteudo.arquivos.filter(a => {
    if (!ignorar.has(chaveNome(a.nome))) return true
    jaExistiam.push(a.nome); return false
  })

  const falhas = []
  // Word de dentro do compactado: junto vai uma cópia em PDF (a IA só lê PDF)
  for (let k = 0; k < lista.length; k++) {
    const a = lista[k]
    if (!ehWord(a.nome) || ignorar.has(chaveNome(nomeConvertido(a.nome)))) continue
    const conv = await wordParaPdf(a.bytes, a.nome)
    if (conv.ok) { lista.splice(k + 1, 0, { nome: conv.nome, bytes: conv.bytes, mimeType: 'application/pdf', convertidoDe: a.nome }); k++ }
    else falhas.push(`${a.nome}: cópia em PDF não gerada — ${conv.erro}`)
  }
  const gravados = new Array(lista.length).fill(null)
  let proximo = 0
  async function trabalhador() {
    while (proximo < lista.length) {
      const i = proximo++
      const a = lista[i]
      const segundos = Math.floor(resta() / 1000) - 2
      if (segundos < 5) { falhas.push(`${a.nome}: tempo esgotado`); continue }
      try {
        const up = await chamarGAS({
          action: 'uploadAnexoEdital',
          base64: a.bytes.toString('base64'), mimeType: a.mimeType,
          nomeArquivo: a.nome, empresaNome: empresaNome || 'Geral',
        }, Math.min(40, segundos))
        if (up?.ok) gravados[i] = { nome: a.nome, url: up.driveFileUrl, id: up.driveFileId, ...(a.convertidoDe ? { convertidoDe: a.convertidoDe } : {}) }
        else falhas.push(`${a.nome}: ${up?.erro || 'falha ao gravar no Drive'}`)
      } catch (e) { falhas.push(`${a.nome}: ${e.message}`) }
    }
  }
  await Promise.all([trabalhador(), trabalhador(), trabalhador(), trabalhador()])
  return { arquivos: gravados.filter(Boolean), jaExistiam, ignorados: conteudo.ignorados, falhas }
}
