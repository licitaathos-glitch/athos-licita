import { NextResponse } from 'next/server'
import { executarCruzamento } from '@/lib/cruzamentoServidor'

export const maxDuration = 300

// Vercel Cron chama às 07h30 (Brasília), meia hora antes do alerta diário das
// 08h — que lê o resultado gravado aqui. Mesmo segredo do alerta (CRON_SECRET).
export async function GET(req) {
  const segredo = process.env.CRON_SECRET
  if (!segredo) return NextResponse.json({ sucesso: false, erro: 'CRON_SECRET não configurado no ambiente.' }, { status: 500 })
  if (req.headers.get('authorization') !== `Bearer ${segredo}`) {
    return NextResponse.json({ sucesso: false, erro: 'Não autorizado.' }, { status: 401 })
  }
  try {
    const r = await executarCruzamento({ dias: 1, prazoMs: 270000, origem: 'cron' })
    return NextResponse.json({ sucesso: true, ...r })
  } catch (e) {
    return NextResponse.json({ sucesso: false, erro: e.message }, { status: 500 })
  }
}
