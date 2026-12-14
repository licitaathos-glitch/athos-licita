// Chave para comparar nomes de anexo sem depender de detalhes: maiúsculas,
// acentos, extensão (.pdf) e pontuação. "EDITAL Nº 71-2026.PDF" e
// "Edital nº 71 2026" dão a mesma chave.
export function chaveNome(nome) {
  return String(nome || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\.(pdf|zip|rar|docx?|xlsx?|odt|ods)$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}
