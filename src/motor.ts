import { createHash, randomInt, randomUUID } from 'node:crypto'
import { NAO_RESPONDEU, NAO_SABE, normalizar, OPCOES_FIXAS } from './estudo.ts'
import type { Estudo, Pergunta, PerguntaFechada } from './estudo.ts'

/**
 * Motor da entrevista. O código decide roteiro, ordem e texto das perguntas;
 * o intérprete (IA) só entende o que a pessoa disse e formula aprofundamentos.
 * Entra texto e sai texto, então um canal de voz pode usar o mesmo motor.
 */

export type Opcao = { valor: string; texto: string }
export type Mensagem = { texto: string; opcoes: Opcao[]; fim: boolean }
export type Fala = { quem: 'agente' | 'participante'; texto: string; opcoes?: string[]; em: string }

export type Resposta =
  | { tipo: 'aberta'; falas: string[]; situacao: 'respondida' | 'nao_respondeu' }
  | { tipo: 'fechada'; valor: string | number; textoOriginal: string }

export type Entrevista = {
  id: string
  estudoId: string
  /** Identifica o roteiro exato usado, para não misturar respostas de versões diferentes. */
  versao: string
  interprete: string
  status: 'consentimento' | 'em_andamento' | 'concluida' | 'recusada' | 'interrompida'
  iniciadaEm: string
  encerradaEm?: string
  perguntaAtual?: string
  /** Após a mensagem de apoio: esperando a pessoa dizer se quer continuar. */
  pausada: boolean
  /** Última pergunta feita (do roteiro ou aprofundamento), para repetir após um esclarecimento. */
  ultimaPergunta: string
  aprofundamentos: number
  tentativas: number
  ordemOpcoes: Record<string, string[]>
  respostas: Record<string, Resposta>
  transcricao: Fala[]
}

/** O que o intérprete devolve sobre a última fala da pessoa. */
export type Leitura = {
  acao: 'responder' | 'aprofundar' | 'esclarecer' | 'pular' | 'acolher' | 'encerrar'
  /** Em pergunta fechada: código da opção, número da escala ou nao_sabe. No consentimento: sim ou nao. */
  valor?: string | number
  /** Resposta a uma dúvida da pessoa. Vale com qualquer ação: dá para responder à pesquisa e perguntar junto. */
  esclarecimento?: string
  /** Transição (responder) ou pergunta de aprofundamento (aprofundar). */
  fala: string
}

export type Situacao = {
  estudo: Estudo
  entrevista: Entrevista
  pergunta: Pergunta | null
  podeAprofundar: boolean
  texto: string
}

export interface Interprete {
  nome: string
  ler(s: Situacao): Promise<Leitura>
}

const MAX_TENTATIVAS = 3
const TRANSICOES = ['Certo.', 'Anotado.', 'Obrigado.']
const OPCOES_PAUSA: Opcao[] = [
  { valor: 'continuar', texto: 'Quero continuar' },
  { valor: 'parar', texto: 'Prefiro parar' },
]
const OPCOES_CONSENTIMENTO: Opcao[] = [
  { valor: 'sim', texto: 'Sim, aceito' },
  { valor: 'nao', texto: 'Não quero participar' },
]

/** Garante uma pergunta por vez, mesmo que o modelo escreva duas. */
export const umaPerguntaSo = (t: string) => {
  const i = t.indexOf('?')
  return (i < 0 ? t : t.slice(0, i + 1)).trim()
}

/** Tira as frases interrogativas: a única pergunta da fala deve ser a do roteiro. */
export const semPerguntas = (t: string) =>
  (t.match(/[^.!?]+[.!?]*\s*/g) ?? []).filter((f) => !f.includes('?')).join('').trim()

/** Quantas perguntas do roteiro ainda podem vir depois da atual, sem contar as já descartadas pelas condições. */
export function perguntasRestantes(estudo: Estudo, e: Entrevista): number {
  const i = estudo.perguntas.findIndex((p) => p.id === e.perguntaAtual)
  return estudo.perguntas.slice(i + 1).filter((q) => {
    if (!q.se) return true
    const alvo = estudo.perguntas.findIndex((p) => p.id === q.se!.pergunta)
    return alvo >= i || condicaoAtendida(q, e)
  }).length
}

function condicaoAtendida(q: Pergunta, e: Entrevista): boolean {
  if (!q.se) return true
  const r = e.respostas[q.se.pergunta]
  return r?.tipo === 'fechada' && q.se.em.includes(r.valor)
}

const juntar = (...partes: string[]) => 
  partes
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/[.!?…]$/.test(p) ? p : `${p}.`))
    .join(' ')

function embaralhar<T>(lista: T[]): T[] {
  const r = [...lista]
  for (let i = r.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[r[i], r[j]] = [r[j]!, r[i]!]
  }
  return r
}

export class Motor {
  readonly estudo: Estudo
  readonly interprete: Interprete
  readonly versao: string

  constructor(estudo: Estudo, interprete: Interprete) {
    this.estudo = estudo
    this.interprete = interprete
    this.versao = createHash('sha256').update(JSON.stringify(estudo)).digest('hex').slice(0, 8)
  }

  iniciar(): { entrevista: Entrevista; mensagem: Mensagem } {
    const entrevista: Entrevista = {
      id: randomUUID(),
      estudoId: this.estudo.id,
      versao: this.versao,
      interprete: this.interprete.nome,
      status: 'consentimento',
      iniciadaEm: new Date().toISOString(),
      ultimaPergunta: this.estudo.apresentacao,
      pausada: false,
      aprofundamentos: 0,
      tentativas: 0,
      ordemOpcoes: {},
      respostas: {},
      transcricao: [],
    }
    for (const p of this.estudo.perguntas) {
      if (p.tipo !== 'escolha') continue
      const sorteaveis = p.opcoes.filter((o) => !o.fixa).map((o) => o.id)
      const fixas = p.opcoes.filter((o) => o.fixa).map((o) => o.id)
      entrevista.ordemOpcoes[p.id] = [...(p.embaralhar ? embaralhar(sorteaveis) : sorteaveis), ...fixas]
    }
    return { entrevista, mensagem: this.#falar(entrevista, this.estudo.apresentacao) }
  }

  /** Não altera a entrevista recebida: se a IA falhar no meio, nada fica pela metade. */
  async responder(atual: Entrevista, texto: string): Promise<{ entrevista: Entrevista; mensagem: Mensagem }> {
    if (atual.encerradaEm) throw new Error('Esta entrevista já terminou.')
    if (atual.versao !== this.versao) throw new Error('O roteiro mudou depois que esta entrevista começou.')
    const e = structuredClone(atual)
    const pergunta = this.#pergunta(e)
    const podeAprofundar = !e.pausada && pergunta?.tipo === 'aberta' && e.aprofundamentos < pergunta.max_aprofundamentos
    const leitura =
      this.#leituraDireta(e, texto) ??
      (await this.interprete.ler({ estudo: this.estudo, entrevista: e, pergunta, podeAprofundar, texto }))
    e.transcricao.push({ quem: 'participante', texto, em: new Date().toISOString() })
    return { entrevista: e, mensagem: this.#avaliar(e, pergunta, podeAprofundar, texto, leitura) }
  }

  encerrar(atual: Entrevista): { entrevista: Entrevista; mensagem: Mensagem } {
    const e = structuredClone(atual)
    return { entrevista: e, mensagem: this.#parar(e) }
  }

  /** Opções da pergunta atual, na ordem sorteada para esta entrevista. */
  opcoes(e: Entrevista): Opcao[] {
    if (e.encerradaEm) return []
    if (e.pausada) return OPCOES_PAUSA
    const p = this.#pergunta(e)
    if (!p) return OPCOES_CONSENTIMENTO
    if (p.tipo === 'aberta') return []
    if (p.tipo === 'escolha') {
      const textos = new Map(p.opcoes.map((o) => [o.id, o.texto]))
      return [...e.ordemOpcoes[p.id]!.map((id) => ({ valor: id, texto: textos.get(id)! })), ...OPCOES_FIXAS]
    }
    const numeros = Array.from({ length: p.max - p.min + 1 }, (_, i) => String(p.min + i))
    return [...numeros.map((n) => ({ valor: n, texto: n })), ...OPCOES_FIXAS]
  }

  #avaliar(e: Entrevista, p: Pergunta | null, podeAprofundar: boolean, texto: string, l: Leitura): Mensagem {
    // Dúvida da pessoa é sempre respondida, qualquer que seja o próximo passo.
    const esclarecimento = semPerguntas(l.esclarecimento ?? '')
    if (l.acao === 'encerrar') return this.#parar(e)
    if (l.acao === 'acolher') {
      if (p?.tipo === 'aberta' && !e.pausada) this.#guardarFala(e, p.id, texto)
      else if (p && p.tipo !== 'aberta' && !e.pausada) {
        const valor = this.#valorValido(p, l.valor)
        if (valor !== undefined) e.respostas[p.id] = { tipo: 'fechada', valor, textoOriginal: texto }
      }
      e.pausada = true
      return this.#falar(e, juntar(this.estudo.apoio, 'Você quer continuar a conversa ou prefere parar por aqui?'))
    }
    if (e.pausada) {
      if (l.valor === 'parar') return this.#parar(e)
      if (l.valor !== 'continuar') {
        return this.#falar(e, juntar(esclarecimento, 'Você quer continuar ou prefere parar por aqui?'))
      }
      e.pausada = false
      const calma = juntar(esclarecimento, 'Está bem, no seu tempo.')
      if (!p) return this.#falar(e, juntar(calma, 'Você aceita participar da pesquisa?'))
      // Se o relato já veio junto com a resposta, insistir na pergunta seria fazer a pessoa repetir.
      return e.respostas[p.id] ? this.#proxima(e, calma) : this.#falar(e, juntar(calma, p.pergunta))
    }

    if (!p) {
      if (l.acao === 'pular' || l.valor === 'nao') return this.#finalizar(e, 'recusada')
      // Só começa com um "sim" claro; dúvida nunca vira autorização.
      if (l.acao === 'responder' && l.valor === 'sim') {
        e.status = 'em_andamento'
        return this.#proxima(e, juntar(esclarecimento, 'Obrigado por topar.'))
      }
      return this.#falar(e, juntar(esclarecimento, 'Você aceita participar da pesquisa?'))
    }

    if (p.tipo === 'aberta') {
      if (l.acao === 'responder' || l.acao === 'aprofundar') this.#guardarFala(e, p.id, texto)
      if (l.acao === 'aprofundar' && podeAprofundar && l.fala.trim()) {
        e.aprofundamentos++
        e.tentativas = 0
        e.ultimaPergunta = umaPerguntaSo(l.fala)
        return this.#falar(e, juntar(esclarecimento, e.ultimaPergunta))
      }
      if (l.acao === 'esclarecer' && ++e.tentativas < MAX_TENTATIVAS) {
        return this.#falar(e, juntar(esclarecimento, e.ultimaPergunta))
      }
      e.respostas[p.id] ??= { tipo: 'aberta', falas: [], situacao: NAO_RESPONDEU }
      const livre = l.acao === 'responder' && this.estudo.modo === 'conversa'
      const transicao = l.acao === 'pular' ? 'Sem problema.' : livre ? semPerguntas(l.fala) : ''
      return this.#proxima(e, juntar(esclarecimento, transicao))
    }

    const valor = l.acao === 'pular' ? NAO_RESPONDEU : l.acao === 'responder' ? this.#valorValido(p, l.valor) : undefined
    if (valor === undefined && ++e.tentativas < MAX_TENTATIVAS) {
      return this.#falar(e, juntar(esclarecimento || 'Desculpe, não entendi.', p.pergunta))
    }
    e.respostas[p.id] = { tipo: 'fechada', valor: valor ?? NAO_RESPONDEU, textoOriginal: texto }
    return this.#proxima(e, esclarecimento)
  }

  #guardarFala(e: Entrevista, id: string, texto: string) {
    const r = e.respostas[id]
    e.respostas[id] = { tipo: 'aberta', falas: [...(r?.tipo === 'aberta' ? r.falas : []), texto], situacao: 'respondida' }
  }

  #valorValido(p: PerguntaFechada, valor: string | number | undefined): string | number | undefined {
    if (valor === NAO_SABE || valor === NAO_RESPONDEU) return valor
    if (p.tipo === 'escolha') return p.opcoes.find((o) => o.id === valor)?.id
    const n = Number(valor)
    return valor !== '' && Number.isInteger(n) && n >= p.min && n <= p.max ? n : undefined
  }

  /** Clique em botão ou resposta idêntica a uma opção dispensa a IA. */
  #leituraDireta(e: Entrevista, texto: string): Leitura | null {
    const alvo = normalizar(texto)
    const opcao = this.opcoes(e).find((o) => normalizar(o.texto) === alvo)
    return opcao ? { acao: 'responder', valor: opcao.valor, fala: '' } : null
  }

  #pergunta(e: Entrevista): Pergunta | null {
    return this.estudo.perguntas.find((p) => p.id === e.perguntaAtual) ?? null
  }

  /** Sem transição própria, usa uma fixa e neutra. */
  #proxima(e: Entrevista, transicao = ''): Mensagem {
    const inicio = this.estudo.perguntas.findIndex((p) => p.id === e.perguntaAtual) + 1
    const p = this.estudo.perguntas.slice(inicio).find((q) => condicaoAtendida(q, e))
    if (!p) return this.#finalizar(e, 'concluida', transicao)
    e.perguntaAtual = p.id
    e.aprofundamentos = 0
    e.tentativas = 0
    e.ultimaPergunta = p.pergunta
    const fixa = TRANSICOES[Object.keys(e.respostas).length % TRANSICOES.length]!
    return this.#falar(e, juntar(transicao || fixa, p.pergunta))
  }

  /** Parar antes do aceite é recusa, não entrevista interrompida. */
  #parar(e: Entrevista): Mensagem {
    return this.#finalizar(e, e.status === 'consentimento' ? 'recusada' : 'interrompida')
  }

  #finalizar(e: Entrevista, status: 'concluida' | 'recusada' | 'interrompida', antes = ''): Mensagem {
    e.status = status
    e.encerradaEm = new Date().toISOString()
    const despedida = {
      concluida: this.estudo.encerramento,
      recusada: 'Tudo bem, sem problema. Obrigado pelo seu tempo.',
      interrompida: 'Tudo bem, paramos por aqui. Obrigado pelo seu tempo.',
    }
    return this.#falar(e, juntar(antes, despedida[status]))
  }

  #falar(e: Entrevista, texto: string): Mensagem {
    const opcoes = this.opcoes(e)
    e.transcricao.push({
      quem: 'agente',
      texto,
      ...(opcoes.length ? { opcoes: opcoes.map((o) => o.texto) } : {}),
      em: new Date().toISOString(),
    })
    return { texto, opcoes, fim: Boolean(e.encerradaEm) }
  }
}
