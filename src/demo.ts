import { normalizar } from './estudo.ts'
import type { Interprete, Leitura, Situacao } from './motor.ts'

/**
 * Intérprete sem IA, por regras simples. Serve para ver o fluxo sem chave de API
 * e para os testes. Não mede a qualidade do agente.
 */
export class InterpreteDemo implements Interprete {
  readonly nome = 'demo-sem-ia'

  async ler({ pergunta, podeAprofundar, entrevista, texto }: Situacao): Promise<Leitura> {
    const t = normalizar(texto)
    if (/\b(quero parar|parar por aqui|encerrar)\b/.test(t)) return { acao: 'encerrar', fala: '' }
    if (texto.trim().endsWith('?')) {
      return { acao: 'esclarecer', esclarecimento: 'No modo demonstração eu não consigo responder dúvidas.', fala: '' }
    }
    if (!pergunta || entrevista.pausada) {
      const sim = /^(sim|aceito|claro|pode ser|quero continuar)\b/.test(t)
      const nao = /^nao( quero.*| aceito| obrigad[oa])?$/.test(t)
      const [a, b] = entrevista.pausada ? ['continuar', 'parar'] : ['sim', 'nao']
      if (sim || nao) return { acao: 'responder', valor: sim ? a : b, fala: '' }
      return { acao: 'esclarecer', fala: '' }
    }
    if (pergunta.tipo !== 'aberta') {
      const achadas =
        pergunta.tipo === 'escolha'
          ? pergunta.opcoes.filter((o) => t.includes(normalizar(o.texto))).map((o) => o.id)
          : (t.match(/\d+/g) ?? [])
      return achadas.length === 1 ? { acao: 'responder', valor: achadas[0]!, fala: '' } : { acao: 'esclarecer', fala: '' }
    }
    if (podeAprofundar && t.split(' ').length < 8) return { acao: 'aprofundar', fala: 'Pode me contar um pouco mais sobre isso?' }
    return { acao: 'responder', fala: '' }
  }
}
