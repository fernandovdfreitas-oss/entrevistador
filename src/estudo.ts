import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'

/** Formato de uma pesquisa. Trocar de pesquisa é trocar este arquivo, nunca o código. */

// Mensagens de erro em português, porque quem edita os estudos é a equipe de pesquisa.
z.config(z.locales.pt())

/** Sem acento, maiúscula nem pontuação, para comparar o que a pessoa escreveu com as opções. */
export const normalizar = (t: string) =>
  t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, 'use só letras minúsculas, números, - e _')
const texto = z.string().trim().min(1)

const base = {
  id: slug,
  pergunta: texto,
  /** Só faz a pergunta se uma pergunta anterior teve uma destas respostas. */
  se: z.strictObject({ pergunta: slug, em: z.array(z.union([z.string(), z.number()])).min(1) }).optional(),
}

const Aberta = z.strictObject({
  ...base,
  tipo: z.literal('aberta'),
  /** O que a pesquisa quer aprender aqui. Orienta o aprofundamento; a pessoa não vê. */
  objetivo: texto,
  /** Use 0 quando a primeira resposta espontânea é o dado, como em questionário eleitoral. */
  max_aprofundamentos: z.number().int().min(0).max(5).default(2),
})

const Escolha = z.strictObject({
  ...base,
  tipo: z.literal('escolha'),
  /** fixa: fica no fim, fora do sorteio (ex.: "Branco ou nulo"). */
  opcoes: z.array(z.strictObject({ id: slug, texto, fixa: z.boolean().default(false) })).min(2),
  /** Sorteia a ordem das opções a cada entrevista, para a ordem não favorecer nenhuma. */
  embaralhar: z.boolean().default(false),
})

const Escala = z.strictObject({
  ...base,
  tipo: z.literal('escala'),
  min: z.number().int().min(0),
  max: z.number().int().max(10),
})

const Pergunta = z.discriminatedUnion('tipo', [Aberta, Escolha, Escala])

/** Códigos reservados: "não sabe" e "não respondeu" são resultados diferentes numa pesquisa. */
export const NAO_SABE = 'nao_sabe'
export const NAO_RESPONDEU = 'nao_respondeu'
export const OPCOES_FIXAS = [
  { valor: NAO_SABE, texto: 'Não sei' },
  { valor: NAO_RESPONDEU, texto: 'Prefiro não responder' },
]

const Estudo = z
  .strictObject({
    id: slug,
    titulo: texto,
    responsavel: texto,
    objetivo: texto,
    publico: texto,
    /** conversa: transições naturais. questionario: transições fixas, iguais para todos. */
    modo: z.enum(['conversa', 'questionario']),
    tom: texto,
    /** Lido palavra por palavra. Precisa dizer que é uma IA e pedir autorização. */
    apresentacao: texto,
    encerramento: texto,
    /** Lido palavra por palavra se a pessoa relatar risco ou sofrimento. */
    apoio: texto,
    /** Fatos que o agente pode usar para responder dúvidas sobre a pesquisa. */
    informacoes: z.array(texto).default([]),
    perguntas: z.array(Pergunta).min(1),
  })
  .superRefine((e, ctx) => {
    const vistas = new Map<string, z.infer<typeof Pergunta>>()
    e.perguntas.forEach((p, i) => {
      const erro = (message: string) => ctx.addIssue({ code: 'custom', message, path: ['perguntas', i] })
      if (vistas.has(p.id)) erro(`id repetido: "${p.id}"`)
      if (p.tipo === 'escala' && p.min >= p.max) erro('min precisa ser menor que max')
      if (p.tipo === 'escolha') {
        const ids = p.opcoes.map((o) => o.id)
        if (new Set(ids).size !== ids.length) erro('há opções com id repetido')
        if (ids.includes(NAO_SABE) || ids.includes(NAO_RESPONDEU)) {
          erro('"não sabe" e "não respondeu" já são oferecidas automaticamente')
        }
        const textos = [...p.opcoes, ...OPCOES_FIXAS].map((o) => normalizar(o.texto))
        if (textos.includes('') || new Set(textos).size !== textos.length) {
          erro('há opções com texto vazio ou igual ao de outra ("Não sei" e "Prefiro não responder" já existem)')
        }
      }
      if (p.se) {
        const alvo = vistas.get(p.se.pergunta)
        if (!alvo) erro(`"se" aponta para "${p.se.pergunta}", que não é uma pergunta anterior`)
        else if (alvo.tipo === 'aberta') erro('"se" só pode depender de pergunta de escolha ou escala')
        else {
          const validos: (string | number)[] = [NAO_SABE, NAO_RESPONDEU]
          if (alvo.tipo === 'escolha') validos.push(...alvo.opcoes.map((o) => o.id))
          else for (let n = alvo.min; n <= alvo.max; n++) validos.push(n)
          for (const v of p.se.em) if (!validos.includes(v)) erro(`"${v}" não é uma resposta possível de "${alvo.id}"`)
        }
      }
      vistas.set(p.id, p)
    })
  })

export type Estudo = z.infer<typeof Estudo>
export type Pergunta = z.infer<typeof Pergunta>
export type PerguntaFechada = Exclude<Pergunta, { tipo: 'aberta' }>

export function lerEstudo(conteudo: string, origem = 'estudo'): Estudo {
  let dados: unknown
  try {
    dados = parse(conteudo)
  } catch (erro) {
    throw new Error(`${origem} não é um YAML válido:\n${(erro as Error).message}`)
  }
  const r = Estudo.safeParse(dados)
  if (!r.success) throw new Error(`${origem} tem problemas:\n${z.prettifyError(r.error)}`)
  return r.data
}

export async function carregarEstudos(pasta: string): Promise<Map<string, Estudo>> {
  const estudos = new Map<string, Estudo>()
  for (const nome of (await readdir(pasta)).filter((n) => /\.ya?ml$/.test(n)).sort()) {
    const estudo = lerEstudo(await readFile(path.join(pasta, nome), 'utf8'), nome)
    if (estudos.has(estudo.id)) throw new Error(`${nome}: já existe um estudo com id "${estudo.id}"`)
    estudos.set(estudo.id, estudo)
  }
  return estudos
}
