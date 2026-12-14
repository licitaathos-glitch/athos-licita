// Baixa um arquivo do Drive pelo Apps Script, de qualquer tamanho até 100 MB.
//
// O Apps Script devolve o arquivo em base64 dentro do JSON, e acima de ~8 MB a
// resposta estoura o limite dele ("Arquivo maior que 8 MB"). Era por isso que
// um edital .rar grande ficava anexado sem abrir. Para arquivo grande, pede em
// partes de 5 MB (ação baixarArquivoDrive com inicio/tamanho — Code.gs versão
// 2026-12-14 em diante), três partes por vez, e junta aqui.
import { chamarGAS } from '@/lib/gas'

const PARTE = 5 * 1024 * 1024
const LIMITE = 100 * 1024 * 1024

export async function baixarDoDrive(driveFileId, prazoMs = 40000) {
  const fim = Date.now() + prazoMs
  const seg = () => Math.max(5, Math.floor((fim - Date.now()) / 1000))

  const r = await chamarGAS({ action: 'baixarArquivoDrive', driveFileId }, Math.min(30, seg()))
  if (r?.ok && r.base64) return { ok: true, bytes: Buffer.from(r.base64, 'base64'), nome: r.nomeArquivo || '' }
  if (!(r && (r.total || /maior que 8 ?MB/i.test(r.erro || '')))) {
    return { ok: false, erro: r?.erro || 'sem resposta do Apps Script' }
  }

  // Arquivo grande: primeira parte também informa o tamanho total
  const primeira = await chamarGAS({ action: 'baixarArquivoDrive', driveFileId, inicio: 0, tamanho: PARTE }, Math.min(30, seg()))
  if (!primeira?.ok || primeira.parte === undefined) {
    return { ok: false, erro: primeira?.parte === undefined && /maior que 8 ?MB/i.test(primeira?.erro || r.erro || '')
      ? 'o arquivo tem mais de 8 MB e o Code.gs no ar ainda é a versão antiga — implante a versão 2026-12-14 (ela entrega arquivos grandes em partes)'
      : (primeira?.erro || 'o Apps Script não devolveu a primeira parte') }
  }
  const total = Number(primeira.total) || 0
  if (total > LIMITE) return { ok: false, erro: `arquivo de ${(total / 1048576).toFixed(0)} MB — acima do limite de 100 MB` }

  const partes = [Buffer.from(primeira.parte, 'base64')]
  const inicios = []
  for (let i = PARTE; i < total; i += PARTE) inicios.push(i)
  let k = 0
  async function trabalhador() {
    while (k < inicios.length) {
      const idx = k++
      if (fim - Date.now() < 4000) throw new Error('tempo esgotado ao baixar o arquivo do Drive em partes')
      let p = null
      for (let t = 0; t < 2 && !p; t++) {
        try {
          const x = await chamarGAS({ action: 'baixarArquivoDrive', driveFileId, inicio: inicios[idx], tamanho: PARTE }, Math.min(30, seg()))
          if (x?.ok && x.parte !== undefined) p = x
        } catch { /* tenta de novo */ }
      }
      if (!p) throw new Error(`falhou a parte ${idx + 2} do arquivo no Drive`)
      partes[idx + 1] = Buffer.from(p.parte, 'base64')
    }
  }
  try {
    await Promise.all([trabalhador(), trabalhador(), trabalhador()])
  } catch (e) { return { ok: false, erro: e.message } }
  const bytes = Buffer.concat(partes)
  if (total && bytes.length !== total) return { ok: false, erro: `arquivo incompleto (${bytes.length} de ${total} bytes)` }
  return { ok: true, bytes, nome: primeira.nomeArquivo || '' }
}
