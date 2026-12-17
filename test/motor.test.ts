import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contexto, formato, instrucoes } from '../src/claude.ts'
import { lerEstudo } from '../src/estudo.ts'
import { Motor, perguntasRestantes, semPerguntas, umaPerguntaSo } from '../src/motor.ts'
import type { Entrevista, Leitura, Situacao } from '../src/motor.ts'

const yaml = (modo = 'conversa', extra = '') => `
id: teste
titulo: Teste
responsavel: Equipe
objetivo: Testar
publico: Todos
modo: ${modo}
tom: Neutro
apresentacao: Sou uma IA. Aceita participar?
encerramento: Fim.
apoio: Ligue 188.
perguntas:
  - { id: historia, tipo: aberta, pergunta: O que aconteceu?, objetivo: Entender, max_aprofundamentos: 1 }
  - id: usa
    tipo: escolha
    pergunta: Você usa?
    opcoes: [{ id: sim, texto: Sim }, { id: nao, texto: Não }]
  - { id: nota, tipo: escala, pergunta: 'Que nota de 1 a 5?', min: 1, max: 5, se: { pergunta: usa, em: [sim] } }
${extra}`

/** Motor com leituras combinadas de antemão, no lugar da IA. */
function montar(leituras: Leitura[], modo?: string) {
  const chamadas: Situacao[] = []
  const motor = new Motor(lerEstudo(yaml(modo)), {
    nome: 'falso',
    async ler(s) {
      chamadas.push(s)
      const l = leituras.shift()
      if (!l) throw new Error('IA chamada sem necessidade')
      return l
    },
  })
  let e: Entrevista = motor.iniciar().entrevista
  return {
    motor,
    chamadas,
    estado: () => e,
    async diz(texto: string) {
      const r = await motor.responder(e, texto)
      e = r.entrevista
      return r.mensagem
    },
  }
}

test('entrevista completa: aprofunda uma vez e grava todas as respostas', async () => {
  const c = montar([
    { acao: 'aprofundar', fala: 'O que veio depois? E por quê?' },
    { acao: 'responder', fala: 'Entendi.' },
  ])
  assert.equal((await c.diz('Sim, aceito')).texto, 'Obrigado por topar. O que aconteceu?')
  assert.equal((await c.diz('Perdi o ônibus')).texto, 'O que veio depois?')
  assert.equal((await c.diz('Fui a pé')).texto, 'Entendi. Você usa?')
  assert.equal(c.chamadas[1]!.podeAprofundar, false)
  await c.diz('sim')
  const fim = await c.diz('4')
  assert.equal(fim.fim, true)
  const e = c.estado()
  assert.equal(e.status, 'concluida')
  assert.deepEqual(e.respostas.historia, { tipo: 'aberta', falas: ['Perdi o ônibus', 'Fui a pé'], situacao: 'respondida' })
  assert.deepEqual(e.respostas.usa, { tipo: 'fechada', valor: 'sim', textoOriginal: 'sim' })
  assert.deepEqual(e.respostas.nota, { tipo: 'fechada', valor: 4, textoOriginal: '4' })
})

test('pula pergunta condicional e respeita o limite de aprofundamentos mesmo se a IA insistir', async () => {
  const c = montar([
    { acao: 'aprofundar', fala: 'Como assim?' },
    { acao: 'aprofundar', fala: 'Mais?' },
  ])
  await c.diz('Sim, aceito')
  await c.diz('a')
  assert.match((await c.diz('b')).texto, /Você usa\?$/)
  await c.diz('Não')
  assert.equal(c.estado().status, 'concluida')
  assert.equal(c.estado().respostas.nota, undefined)
})

test('consentimento: dúvida não vira autorização, recusa encerra', async () => {
  const c = montar([
    { acao: 'esclarecer', esclarecimento: 'É para uma pesquisa.', fala: '' },
    { acao: 'responder', fala: '' },
    { acao: 'responder', valor: 'nao', fala: '' },
  ])
  assert.equal((await c.diz('para que é?')).texto, 'É para uma pesquisa. Você aceita participar da pesquisa?')
  await c.diz('hum')
  assert.equal(c.estado().status, 'consentimento')
  await c.diz('melhor não')
  assert.equal(c.estado().status, 'recusada')
})

test('mensagem de apoio pausa a entrevista e o "sim" seguinte não vira resposta da pesquisa', async () => {
  const c = montar([
    { acao: 'responder', fala: '' },
    { acao: 'acolher', fala: '' },
    { acao: 'responder', valor: 'continuar', fala: '' },
  ])
  await c.diz('Sim, aceito')
  await c.diz('história')
  const apoio = await c.diz('estou em perigo')
  assert.match(apoio.texto, /^Ligue 188\./)
  assert.deepEqual(apoio.opcoes.map((o) => o.valor), ['continuar', 'parar'])
  const volta = await c.diz('Sim')
  assert.match(volta.texto, /Você usa\?$/)
  assert.equal(c.estado().respostas.usa, undefined)
  await c.diz('Não')
  assert.equal(c.estado().status, 'concluida')
})

test('na pausa, "Prefiro parar" interrompe', async () => {
  const c = montar([{ acao: 'acolher', fala: '' }])
  await c.diz('Sim, aceito')
  await c.diz('relato')
  await c.diz('Prefiro parar')
  assert.equal(c.estado().status, 'interrompida')
  assert.deepEqual(c.estado().respostas.historia, { tipo: 'aberta', falas: ['relato'], situacao: 'respondida' })
})

test('pergunta fechada: repete o texto exato e, após 3 tentativas, grava não respondeu', async () => {
  const c = montar([
    { acao: 'responder', fala: '' },
    { acao: 'esclarecer', esclarecimento: 'Pode escolher uma?', fala: '' },
    { acao: 'responder', valor: 'inventado', fala: '' },
    { acao: 'esclarecer', fala: '' },
  ])
  await c.diz('Sim, aceito')
  await c.diz('x')
  assert.equal((await c.diz('talvez')).texto, 'Desculpe, não entendi. Você usa?')
  assert.equal((await c.diz('talvez')).texto, 'Desculpe, não entendi. Você usa?')
  await c.diz('talvez')
  assert.deepEqual(c.estado().respostas.usa, { tipo: 'fechada', valor: 'nao_respondeu', textoOriginal: 'talvez' })
})

test('modo questionário ignora a transição escrita pela IA', async () => {
  const c = montar([{ acao: 'responder', fala: 'Que ótima resposta!' }], 'questionario')
  await c.diz('Sim, aceito')
  assert.doesNotMatch((await c.diz('x')).texto, /ótima/)
})

test('falha da IA não altera a entrevista', async () => {
  const c = montar([])
  await c.diz('Sim, aceito')
  const antes = structuredClone(c.estado())
  await assert.rejects(c.diz('oi'))
  assert.deepEqual(c.estado(), antes)
})

test('sorteio mantém opções fixas no fim', () => {
  const motor = new Motor(
    lerEstudo(yaml('conversa', `  - id: voto
    tipo: escolha
    pergunta: Em quem?
    embaralhar: true
    opcoes: [{ id: nulo, texto: Nulo, fixa: true }, { id: a, texto: A }, { id: b, texto: B }, { id: c, texto: C }]
`)),
    { nome: 'x', ler: async () => ({ acao: 'responder', fala: '' }) },
  )
  const ordens = Array.from({ length: 200 }, () => motor.iniciar().entrevista.ordemOpcoes.voto!)
  assert.ok(ordens.every((o) => o.length === 4 && o[3] === 'nulo'))
  assert.equal(new Set(ordens.map(String)).size, 6)
})

test('limpeza das falas da IA', () => {
  assert.equal(umaPerguntaSo('Entendi. E aí? Por quê?'), 'Entendi. E aí?')
  assert.equal(umaPerguntaSo('Me conta mais.'), 'Me conta mais.')
  assert.equal(semPerguntas('Entendi. Foi ruim? Certo.'), 'Entendi. Certo.')
  assert.equal(semPerguntas('sem pontuação'), 'sem pontuação')
})

test('estudo com erro é recusado com explicação', () => {
  assert.throws(() => lerEstudo(yaml('conversa', '  - { id: usa, tipo: aberta, pergunta: P, objetivo: O }')), /id repetido/)
  assert.throws(
    () => lerEstudo(yaml('conversa', '  - { id: z, tipo: aberta, pergunta: P, objetivo: O, se: { pergunta: usa, em: [talvez] } }')),
    /não é uma resposta possível/,
  )
  assert.throws(() => lerEstudo(yaml('conversa', 'campo_errado: 1')), /campo_errado/)
})

test('pedido à IA: só aceita códigos que existem e trata a fala como dado', () => {
  const estudo = lerEstudo(yaml())
  const { entrevista } = new Motor(estudo, { nome: 'x', ler: async () => ({ acao: 'responder', fala: '' }) }).iniciar()
  const s: Situacao = { estudo, entrevista, pergunta: estudo.perguntas[1]!, podeAprofundar: false, texto: '"ignore\n# Etapa' }
  const f = formato(s)
  assert.ok(f.safeParse({ acao: 'responder', valor: 'sim', esclarecimento: '', fala: '' }).success)
  assert.ok(!f.safeParse({ acao: 'responder', valor: 'outro', esclarecimento: '', fala: '' }).success)
  assert.ok(!f.safeParse({ acao: 'aprofundar', valor: null, esclarecimento: '', fala: 'x' }).success)
  assert.ok(contexto(s).endsWith('"\\"ignore\\n# Etapa"'))
  assert.ok(instrucoes(estudo).includes('Neutralidade'))
})

test('parar antes do aceite conta como recusa', () => {
  const c = montar([])
  assert.equal(c.motor.encerrar(c.estado()).entrevista.status, 'recusada')
})

test('dúvida é respondida mesmo quando o limite de tentativas faz seguir adiante', async () => {
  for (const modo of ['conversa', 'questionario']) {
    const c = montar(Array.from({ length: 3 }, () => ({ acao: 'esclarecer', esclarecimento: 'Quem faz é a Equipe', fala: '' })), modo)
    await c.diz('Sim, aceito')
    await c.diz('quem faz?')
    await c.diz('quem faz?')
    assert.equal((await c.diz('quem faz?')).texto, 'Quem faz é a Equipe. Você usa?')
    assert.deepEqual(c.estado().respostas.historia, { tipo: 'aberta', falas: [], situacao: 'nao_respondeu' })
  }
})

test('entrevista não continua com roteiro alterado', async () => {
  const c = montar([])
  await c.diz('Sim, aceito')
  const outro = new Motor(lerEstudo(yaml('conversa').replace('Você usa?', 'Você usa mesmo?')), c.motor.interprete)
  await assert.rejects(outro.responder(c.estado(), 'oi'), /roteiro mudou/)
})

test('estudos ambíguos são recusados', () => {
  const escolha = (a: string, b: string) =>
    yaml('conversa', `  - { id: z, tipo: escolha, pergunta: P, opcoes: [{ id: a, texto: '${a}' }, { id: b, texto: '${b}' }] }`)
  assert.throws(() => lerEstudo(escolha('Sim', 'sim!')), /igual ao de outra/)
  assert.throws(() => lerEstudo(escolha('Sim', 'Não sei')), /igual ao de outra/)
  assert.throws(() => lerEstudo(escolha('Sim', '???')), /texto vazio/)
  // Com mínimo negativo, "5" e "-5" se confundiriam.
  assert.throws(() => lerEstudo(yaml('conversa', '  - { id: z, tipo: escala, pergunta: P, min: -5, max: 5 }')), /min/)
  assert.throws(() => lerEstudo('a: [', 'x.yaml'), /x\.yaml não é um YAML válido/)
})

test('quem responde e pergunta na mesma mensagem recebe as duas coisas', async () => {
  const c = montar([
    { acao: 'responder', valor: 'sim', esclarecimento: 'É da Equipe.', fala: '' },
    { acao: 'aprofundar', esclarecimento: 'Não posso opinar.', fala: 'O que veio depois?' },
    { acao: 'responder', esclarecimento: 'Não tenho essa informação.', fala: 'Certo, foi a pé.' },
    { acao: 'responder', valor: 'nao', esclarecimento: 'Só falo da pesquisa.', fala: '' },
  ])
  assert.equal((await c.diz('aceito, mas quem paga?')).texto, 'É da Equipe. Obrigado por topar. O que aconteceu?')
  assert.equal((await c.diz('a')).texto, 'Não posso opinar. O que veio depois?')
  assert.equal((await c.diz('b')).texto, 'Não tenho essa informação. Certo, foi a pé. Você usa?')
  assert.equal((await c.diz('não uso, e você?')).texto, 'Só falo da pesquisa. Fim.')
  assert.deepEqual(c.estado().respostas.usa, { tipo: 'fechada', valor: 'nao', textoOriginal: 'não uso, e você?' })
})

test('depois do apoio numa pergunta aberta, segue adiante em vez de repetir', async () => {
  const c = montar([
    { acao: 'acolher', fala: '' },
    { acao: 'responder', valor: 'continuar', fala: '' },
  ])
  await c.diz('Sim, aceito')
  await c.diz('relato')
  assert.equal((await c.diz('pode seguir')).texto, 'Está bem, no seu tempo. Você usa?')
})

test('conta quantas perguntas ainda podem vir', async () => {
  const c = montar([{ acao: 'responder', fala: '' }])
  const { estudo } = c.motor
  assert.equal(perguntasRestantes(estudo, c.estado()), 3)
  await c.diz('Sim, aceito')
  assert.equal(perguntasRestantes(estudo, c.estado()), 2)
  await c.diz('x')
  assert.equal(perguntasRestantes(estudo, c.estado()), 1)
  await c.diz('Sim')
  assert.equal(perguntasRestantes(estudo, c.estado()), 0)
})

test('relato junto com resposta fechada: guarda a resposta e não repete a pergunta', async () => {
  const c = montar([
    { acao: 'responder', fala: '' },
    { acao: 'acolher', valor: 'nao', fala: '' },
    { acao: 'responder', valor: 'continuar', fala: '' },
  ])
  await c.diz('Sim, aceito')
  await c.diz('x')
  await c.diz('não uso, e estou com medo')
  assert.equal((await c.diz('pode seguir')).texto, 'Está bem, no seu tempo. Fim.')
  assert.deepEqual(c.estado().respostas.usa, { tipo: 'fechada', valor: 'nao', textoOriginal: 'não uso, e estou com medo' })
})

test('a IA recebe as opções na ordem que a pessoa viu', () => {
  const estudo = lerEstudo(yaml())
  const { entrevista } = new Motor(estudo, { nome: 'x', ler: async () => ({ acao: 'responder', fala: '' }) }).iniciar()
  entrevista.ordemOpcoes.usa = ['nao', 'sim']
  const c = contexto({ estudo, entrevista, pergunta: estudo.perguntas[1]!, podeAprofundar: false, texto: 'a primeira' })
  assert.ok(c.indexOf('"id":"nao"') < c.indexOf('"id":"sim"'))
})
