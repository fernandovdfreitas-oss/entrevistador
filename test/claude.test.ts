import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { InterpreteClaude } from '../src/claude.ts'
import { carregarEstudos } from '../src/estudo.ts'
import { Motor } from '../src/motor.ts'

/** API falsa local: confere o que enviamos e como lidamos com cada tipo de resposta. Não testa a IA. */
let pedido: any
let resposta = { stop_reason: 'end_turn', texto: '' }
const api = createServer(async (req, res) => {
  let t = ''
  for await (const parte of req) t += parte
  pedido = JSON.parse(t)
  const content = resposta.texto ? [{ type: 'text', text: resposta.texto }] : []
  const corpo = { id: 'm', type: 'message', role: 'assistant', model: 'x', content, usage: { input_tokens: 1, output_tokens: 1 } }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...corpo, stop_reason: resposta.stop_reason }))
})
const estudo = (await carregarEstudos(path.join(import.meta.dirname, '..', 'estudos'))).get('bilhete-unico')!

before(async () => {
  await new Promise<void>((ok) => api.listen(0, '127.0.0.1', ok))
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
  process.env.ANTHROPIC_API_KEY = 'chave-falsa-de-teste'
})
after(() => api.close())

test('lê a resposta estruturada e segue a entrevista', async () => {
  resposta = { stop_reason: 'end_turn', texto: '{"acao":"responder","valor":"sim","esclarecimento":"","fala":""}' }
  const m = new Motor(estudo, new InterpreteClaude('claude-sonnet-5-5'))
  const r = await m.responder(m.iniciar().entrevista, 'bora')
  assert.equal(r.entrevista.status, 'em_andamento')
  assert.equal(pedido.fallbacks, 'default')
})

test('recusa do modelo no consentimento não vira aceite', async () => {
  resposta = { stop_reason: 'refusal', texto: '' }
  const m = new Motor(estudo, new InterpreteClaude('claude-sonnet-5-5'))
  const r = await m.responder(m.iniciar().entrevista, 'bora')
  assert.equal(r.entrevista.status, 'consentimento')
})

test('resposta cortada vira erro, para a pessoa reenviar', async () => {
  const m = new Motor(estudo, new InterpreteClaude('claude-sonnet-5-5'))
  resposta = { stop_reason: 'max_tokens', texto: '' }
  await assert.rejects(m.responder(m.iniciar().entrevista, 'bora'), /incompleta/)
  resposta = { stop_reason: 'max_tokens', texto: '{"acao":"resp' }
  await assert.rejects(m.responder(m.iniciar().entrevista, 'bora'))
})

test('com Haiku, não envia o recurso que ele não suporta', async () => {
  resposta = { stop_reason: 'end_turn', texto: '{"acao":"responder","valor":"sim","esclarecimento":"","fala":""}' }
  const m = new Motor(estudo, new InterpreteClaude('claude-haiku-5-5'))
  await m.responder(m.iniciar().entrevista, 'bora')
  assert.equal(pedido.fallbacks, undefined)
})
