import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { Armazem } from '../src/armazem.ts'
import { InterpreteDemo } from '../src/demo.ts'
import { carregarEstudos } from '../src/estudo.ts'
import { paraCsv } from '../src/exportar.ts'
import { criarServidor } from '../src/servidor.ts'

const estudos = await carregarEstudos(path.join(import.meta.dirname, '..', 'estudos'))
const pasta = await mkdtemp(path.join(tmpdir(), 'entrevistador-'))
const armazem = new Armazem(pasta)
const servidor = criarServidor(estudos, new InterpreteDemo(), armazem)
let base = ''

before(async () => {
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`
})
after(async () => {
  servidor.close()
  await rm(pasta, { recursive: true })
})

async function post(url: string, corpo: unknown) {
  const r = await fetch(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(corpo),
  })
  return { status: r.status, dados: (await r.json()) as any }
}

async function conversar(estudo: string, falas: string[]) {
  const rota = `/api/estudos/${estudo}/entrevistas`
  const { dados } = await post(rota, {})
  let ultima = dados.mensagem
  for (const texto of falas) ultima = (await post(`${rota}/${dados.id}/mensagens`, { texto })).dados.mensagem
  return { id: dados.id as string, rota: `${rota}/${dados.id}`, ultima }
}

test('os dois estudos de exemplo vão do início ao fim e saem no CSV', async () => {
  const longa = 'Saí de casa cedo, peguei o ônibus e depois o trem até o centro'
  const a = await conversar('bilhete-unico', ['Sim, aceito', 'Uso', longa, longa, '2', '=SOMA(1;1) mais ônibus de noite no meu bairro'])
  assert.equal(a.ultima.fim, true)
  const b = await conversar('opiniao-eleitoral', ['Sim, aceito', '25 a 44 anos', 'Saúde', 'Regular', 'Não decidi', 'Branco ou nulo'])
  assert.equal(b.ultima.fim, true)

  const csv = paraCsv(estudos.get('bilhete-unico')!, await armazem.listar('bilhete-unico'))
  assert.match(csv, /"concluida"/)
  assert.match(csv, /"'=SOMA/)
  const [e] = await armazem.listar('opiniao-eleitoral')
  assert.deepEqual(e!.respostas.voto_estimulado, { tipo: 'fechada', valor: 'branco_nulo', textoOriginal: 'Branco ou nulo' })
})

test('menor de 16 não segue no questionário eleitoral', async () => {
  const c = await conversar('opiniao-eleitoral', ['Sim, aceito', 'Menos de 16 anos'])
  assert.equal(c.ultima.fim, true)
})

test('quem recusa não tem a conversa guardada', async () => {
  const c = await conversar('bilhete-unico', ['Meu nome é Fulano e aceito pensar', 'Não quero participar'])
  const e = await armazem.ler('bilhete-unico', c.id)
  assert.equal(e!.status, 'recusada')
  assert.deepEqual(e!.transcricao, [])
  assert.equal((await post(`${c.rota}/mensagens`, { texto: 'oi' })).status, 409)
})

test('pedidos inválidos são recusados', async () => {
  const c = await conversar('bilhete-unico', [])
  assert.equal((await post(`${c.rota}/mensagens`, { texto: '  ' })).status, 400)
  assert.equal((await post(`${c.rota}/mensagens`, { texto: 'a'.repeat(4001) })).status, 413)
  assert.equal((await post('/api/estudos/nao-existe/entrevistas', {})).status, 404)
  assert.equal((await fetch(`${base}/api/estudos/bilhete-unico/entrevistas`, { method: 'POST', body: '{}' })).status, 415)
})

test('antes do aceite, o que a pessoa diz não vai para o disco', async () => {
  const c = await conversar('bilhete-unico', ['Meu nome é Fulana'])
  const arquivo = path.join(pasta, 'bilhete-unico', `${c.id}.json`)
  assert.doesNotMatch(await readFile(arquivo, 'utf8'), /Fulana/)
  await post(`${c.rota}/encerrar`, {})
  const e = await armazem.ler('bilhete-unico', c.id)
  assert.equal(e!.status, 'recusada')
  assert.deepEqual(e!.transcricao, [])
})

test('no modo demonstração, dúvida não vira aceite', async () => {
  const c = await conversar('bilhete-unico', ['pode me explicar melhor?'])
  assert.equal((await armazem.ler('bilhete-unico', c.id))!.status, 'consentimento')
})

test('endereço malformado não derruba o servidor', async () => {
  const porta = (servidor.address() as AddressInfo).port
  const resposta = await new Promise<string>((ok, falha) => {
    const s = connect(porta, '127.0.0.1', () => s.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'))
    s.once('data', (d) => ok(d.toString())).once('error', falha)
  })
  assert.match(resposta, /^HTTP\/1\.1 404/)
  assert.equal((await fetch(`${base}/api/estudos`)).status, 200)
})

test('roteiro alterado no meio da entrevista devolve aviso claro', async () => {
  const c = await conversar('bilhete-unico', ['Sim, aceito'])
  const e = await armazem.ler('bilhete-unico', c.id)
  await armazem.salvar({ ...e!, versao: 'antiga' })
  const r = await post(`${c.rota}/mensagens`, { texto: 'oi' })
  assert.equal(r.status, 409)
  assert.match(r.dados.erro, /roteiro mudou/)
})
