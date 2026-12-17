import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Armazem } from './armazem.ts'
import { carregarEstudos } from './estudo.ts'
import type { Estudo } from './estudo.ts'
import type { Entrevista } from './motor.ts'

/** Aspas sempre, e apóstrofo antes de =,+,-,@ para a planilha não executar texto como fórmula. */
const celula = (v: string | number) => {
  const t = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v)
  return `"${t.replaceAll('"', '""')}"`
}

/** Uma linha por entrevista. Separador ; e BOM, para abrir certo no Excel em português. */
export function paraCsv(estudo: Estudo, entrevistas: Entrevista[]): string {
  const cabecalho = ['entrevista', 'roteiro', 'status', 'inicio', 'fim', 'interprete', ...estudo.perguntas.map((p) => p.id)]
  const linhas = entrevistas.map((e) => [
    e.id,
    e.versao,
    e.status,
    e.iniciadaEm,
    e.encerradaEm ?? '',
    e.interprete,
    ...estudo.perguntas.map((p) => {
      const r = e.respostas[p.id]
      if (!r) return ''
      if (r.tipo === 'fechada') return r.valor
      return r.falas.join(' | ') || r.situacao
    }),
  ])
  return '\uFEFF' + [cabecalho, ...linhas].map((l) => l.map(celula).join(';')).join('\r\n') + '\r\n'
}

if (import.meta.main) {
  const raiz = path.join(import.meta.dirname, '..')
  const demo = process.argv.includes('--demo')
  const id = process.argv.slice(2).find((a) => !a.startsWith('--'))
  const estudos = await carregarEstudos(path.join(raiz, 'estudos')).catch((erro: Error) => {
    console.error(erro.message)
    process.exit(1)
  })
  const estudo = id ? estudos.get(id) : undefined
  if (!estudo) {
    console.error(`Uso: npm run exportar <estudo>\nEstudos: ${[...estudos.keys()].join(', ')}`)
    process.exit(1)
  }
  const entrevistas = await new Armazem(path.join(raiz, 'entrevistas', demo ? 'demo' : 'reais')).listar(estudo.id)
  const destino = path.join(raiz, 'exportacoes', `${estudo.id}${demo ? '-demo' : ''}.csv`)
  await mkdir(path.dirname(destino), { recursive: true })
  await writeFile(destino, paraCsv(estudo, entrevistas)).catch((erro: NodeJS.ErrnoException) => {
    if (erro.code !== 'EBUSY' && erro.code !== 'EPERM') throw erro
    console.error(`Não consegui gravar ${destino}. Feche a planilha no Excel e tente de novo.`)
    process.exit(1)
  })
  console.log(`${entrevistas.length} entrevista(s) em ${destino}`)
}
