import { NextResponse } from 'next/server'
import { chamarGAS } from '@/lib/gas'
import { getUsuarioFromReq, podeEditar, podeAcessarMenu } from '@/lib/auth'
import { normalizarUrlPNCP } from '@/lib/pncpArquivos'
import { tipoCompactado } from '@/lib/descompactar'
import { abrirEGravar } from '@/lib/abrirCompactado'
import { tipoWord, wordParaPdf } from '@/lib/wordParaPdf'

export const maxDuration = 60

// Baixa um documento publicado no PNCP e grava na pasta da empresa no Drive.
// O download é feito aqui no servidor; o Apps Script só recebe o arquivo pronto.
export async function POST(req) {
  const inicioRota = Date.now()
  try {
    const usuario = await getUsuarioFromReq(req)
    if (!usuario) return NextResponse.json({ sucesso: false, erro: 'Não autenticado.' }, { status: 401 })
    if (!podeAcessarMenu(usuario, 'licitacoes')) return NextResponse.json({ sucesso: false, erro: 'Sem acesso ao módulo.' }, { status: 403 })
    if (!podeEditar(usuario)) return NextResponse.json({ sucesso: false, erro: 'Seu perfil é somente consulta.' }, { status: 403 })

    const corpo = await req.json()
    const { nomeArquivo, empresaNome } = corpo
    // Tira a porta interna (:58442) que a API do PNCP põe nos endereços dos documentos
    const url = corpo.url ? normalizarUrlPNCP(corpo.url) : ''
    if (!url) return NextResponse.json({ sucesso: false, erro: 'URL do documento não informada.' })
    let host = ''
    try { host = new URL(url).hostname.toLowerCase() } catch {
      return NextResponse.json({ sucesso: false, erro: 'URL do documento inválida.' })
    }
    if (host !== 'pncp.gov.br' && !host.endsWith('.pncp.gov.br')) {
      return NextResponse.json({ sucesso: false, erro: 'Só é possível baixar documentos do próprio PNCP.' })
    }

    // Nunca deixa o download do PNCP ficar pendurado sem resposta.
    // Tenta 3 vezes com uma pequena pausa — Connect Timeout costuma ser
    // instabilidade momentânea de rede, não o link em si.
    // O PNCP responde 301 nesses endereços e o "redirect: follow" do Node não
    // segue (foi o que impedia a extração de funcionar). Seguimos o Location
    // na mão, até três saltos, sem sair do domínio do PNCP.
    // Orçamento total de tempo: a função da Vercel é encerrada aos 60 s sem
    // devolver JSON, e o navegador só descobria isso depois de esperar tudo.
    // Respondendo com erro limpo em ~42 s, o cliente já pode tentar o Apps Script.
    const fim = Date.now() + 38000
    const estouro = () => { const e = new Error('tempo esgotado'); e.name = 'AbortError'; return e }
    async function pegar(endereco) {
      const restante = fim - Date.now()
      if (restante < 2000) throw estouro()
      const controlador = new AbortController()
      const timer = setTimeout(() => controlador.abort(), Math.min(15000, restante))
      try {
        return await fetch(endereco, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; AthosLicita/1.0)',
            'Accept': '*/*', 'Referer': 'https://pncp.gov.br/',
          },
          redirect: 'manual', cache: 'no-store', signal: controlador.signal,
        })
      } finally {
        clearTimeout(timer)
      }
    }

    async function baixar() {
      let atual = url
      let resp = await pegar(atual)
      let saltos = 0
      while (resp && [301, 302, 303, 307, 308].includes(resp.status) && saltos < 3) {
        const destino = resp.headers.get('location')
        if (!destino) break
        const proxima = new URL(destino, atual).toString()
        if (proxima === atual) break
        const h = new URL(proxima).hostname
        if (h !== 'pncp.gov.br' && !h.endsWith('.pncp.gov.br')) break
        atual = proxima
        saltos++
        resp = await pegar(atual)
      }
      return resp
    }
    const espera = ms => new Promise(res => setTimeout(res, ms))
    let r, ultimoErro
    for (let tentativa = 1; tentativa <= 3; tentativa++) {
      try { r = await baixar(); break }
      catch (e) {
        ultimoErro = e
        if (tentativa < 3 && fim - Date.now() > 4000) await espera(800); else break
      }
    }
    if (!r) {
      const causa = ultimoErro.cause?.message || ultimoErro.cause?.code || ''
      return NextResponse.json({ sucesso: false, erro: ultimoErro.name === 'AbortError'
        ? 'O PNCP não respondeu a tempo ao baixar o arquivo, depois de 3 tentativas.'
        : 'Erro ao baixar (3 tentativas): ' + ultimoErro.message + (causa ? ' (' + causa + ')' : '') })
    }
    if (!r.ok) return NextResponse.json({ sucesso: false, erro: `O PNCP respondeu HTTP ${r.status} ao baixar o arquivo.` })

    // O corpo do arquivo também tem prazo — antes só o início da resposta tinha
    let buffer
    try {
      let t
      const corpo = await Promise.race([
        r.arrayBuffer(),
        new Promise((_, rej) => { t = setTimeout(() => rej(estouro()), Math.max(3000, fim - Date.now())) }),
      ]).finally(() => clearTimeout(t))
      buffer = Buffer.from(corpo)
    } catch (e) {
      return NextResponse.json({ sucesso: false, erro: 'O PNCP não respondeu a tempo ao baixar o conteúdo do arquivo (tempo esgotado).' })
    }
    const tipo = r.headers.get('content-type') || 'application/pdf'
    // Preserva a extensão sugerida pelo cabeçalho, quando o nome vier sem ela
    let nome = nomeArquivo || 'documento.pdf'
    // Compactado reconhecido pelo conteúdo (o nome do PNCP às vezes vem sem
    // extensão, ou com .pdf errado): a tela abre .rar/.zip pela extensão
    const compactado = tipoCompactado(buffer, nome)
    const word = compactado ? '' : tipoWord(buffer, nome)
    if (word && !/\.(docx|docm|doc)$/i.test(nome)) {
      nome = nome.replace(/\.pdf$/i, '') + '.' + word
    } else if (compactado && !new RegExp('\\.' + compactado + '$', 'i').test(nome)) {
      nome = nome.replace(/\.pdf$/i, '') + '.' + compactado
    } else if (!/\.[a-z0-9]{2,5}$/i.test(nome)) {
      if (tipo.includes('pdf')) nome += '.pdf'
      else if (tipo.includes('zip')) nome += '.zip'
      else if (tipo.includes('word')) nome += '.docx'
    }

    // Edital em .rar/.zip: abre aqui mesmo, com o arquivo já em memória, e
    // grava no Drive só o que está dentro. Assim não importa o tamanho do
    // compactado (o caminho pelo Drive esbarrava no limite de 8 MB do Apps Script).
    let avisoCompactado = ''
    if (compactado && corpo.abrirCompactado) {
      const prazo = 57000 - (Date.now() - inicioRota)
      if (prazo > 12000) {
        const res = await abrirEGravar({ bytes: buffer, nome, empresaNome, ignorarNomes: corpo.ignorarNomes, prazoMs: prazo - 2000 })
        if (!res.erro && (res.arquivos.length || res.jaExistiam.length)) {
          return NextResponse.json({ sucesso: true, nome, compactado: true, arquivos: res.arquivos,
            jaExistiam: res.jaExistiam, ignorados: res.ignorados, falhas: res.falhas })
        }
        avisoCompactado = res.erro || (res.falhas || []).join(' · ') || 'não consegui abrir'
      } else {
        avisoCompactado = 'sem tempo para abrir depois do download'
      }
    }

    if (buffer.length > 25 * 1024 * 1024) {
      return NextResponse.json({ sucesso: false, erro: 'Arquivo maior que 25 MB' + (avisoCompactado ? ` (compactado: ${avisoCompactado})` : '') + ' — baixe manualmente e anexe.' })
    }

    const up = await chamarGAS({
      action: 'uploadAnexoEdital',
      base64: buffer.toString('base64'),
      mimeType: tipo.split(';')[0],
      nomeArquivo: nome,
      empresaNome: empresaNome || 'Geral',
    })
    if (!up || !up.ok) return NextResponse.json({ sucesso: false, erro: (up && up.erro) || 'Falha ao gravar no Drive.' })

    // Word: grava junto uma cópia em PDF, que é o que a IA consegue ler
    let convertido = null, avisoWord = ''
    if (word && corpo.converterWord !== false) {
      const conv = await wordParaPdf(buffer, nome)
      if (conv.ok) {
        try {
          const upPdf = await chamarGAS({ action: 'uploadAnexoEdital', base64: conv.bytes.toString('base64'),
            mimeType: 'application/pdf', nomeArquivo: conv.nome, empresaNome: empresaNome || 'Geral' })
          if (upPdf?.ok) convertido = { nome: conv.nome, url: upPdf.driveFileUrl, id: upPdf.driveFileId, convertidoDe: nome }
          else avisoWord = 'cópia em PDF não gravada: ' + (upPdf?.erro || 'erro')
        } catch (e) { avisoWord = 'cópia em PDF não gravada: ' + e.message }
      } else avisoWord = 'cópia em PDF não gerada: ' + conv.erro
    }

    return NextResponse.json({ sucesso: true, nome, url: up.driveFileUrl, id: up.driveFileId, avisoCompactado, convertido, avisoWord })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: 'Erro ao anexar: ' + e.message }, { status: 500 })
  }
}
