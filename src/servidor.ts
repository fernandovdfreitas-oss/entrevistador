import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server } from 'node:http'
import path from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { Armazem } from './armazem.ts'
import { InterpreteClaude } from './claude.ts'
import { InterpreteDemo } from './demo.ts'
import { carregarEstudos } from './estudo.ts'
import type { Estudo } from './estudo.ts'
import { Motor } from './motor.ts'
import type { Interprete } from './motor.ts'

const RAIZ = path.join(import.meta.dirname, '..')
const MAX_CARACTERES = 4000

class ErroHttp extends Error {
  readonly status: number
  constructor(status: number, mensagem: string) {
    super(mensagem)
    this.status = status
  }
}

async function lerCorpo(req: IncomingMessage): Promise<Record<string, unknown>> {
  // Exigir JSON impede que outro site aberto no navegador envie formulários para cá.
  if (!req.headers['content-type']?.startsWith('application/json')) throw new ErroHttp(415, 'Envie JSON.')
  const partes: Buffer[] = []
  let tamanho = 0
  for await (const parte of req as AsyncIterable<Buffer>) {
    tamanho += parte.length
    if (tamanho > 64_000) throw new ErroHttp(413, 'Mensagem grande demais.')
    partes.push(parte)
  }
  try {
    const corpo: unknown = JSON.parse(Buffer.concat(partes).toString('utf8'))
    if (corpo && typeof corpo === 'object') return corpo as Record<string, unknown>
  } catch {}
  throw new ErroHttp(400, 'JSON inválido.')
}

function traduzirErro(erro: unknown): ErroHttp {
  if (erro instanceof ErroHttp) return erro
  console.error(erro)
  if (erro instanceof Anthropic.AuthenticationError) return new ErroHttp(503, 'A chave da API não foi aceita. Confira o arquivo .env.')
  if (erro instanceof Anthropic.CredentialsError) return new ErroHttp(503, 'Falta a chave da API. Preencha o arquivo .env e reinicie.')
  if (erro instanceof Anthropic.RateLimitError) return new ErroHttp(503, 'Muitas mensagens agora. Espere um pouco e envie de novo.')
  if (erro instanceof Anthropic.APIError) return new ErroHttp(502, 'A IA não respondeu. Sua mensagem não se perdeu: envie de novo.')
  return new ErroHttp(500, 'Algo deu errado aqui. Tente enviar de novo.')
}

export function criarServidor(estudos: Map<string, Estudo>, interprete: Interprete, armazem: Armazem): Server {
  const ocupadas = new Set<string>()

  async function api(req: IncomingMessage, caminho: string): Promise<unknown> {
    if (req.method === 'GET' && caminho === '/api/estudos') {
      return {
        demo: interprete.nome === 'demo-sem-ia',
        estudos: [...estudos.values()].map(({ id, titulo, publico }) => ({ id, titulo, publico })),
      }
    }
    const rota = /^\/api\/estudos\/([a-z0-9_-]+)\/entrevistas(?:\/([0-9a-f-]{36})\/(mensagens|encerrar))?$/.exec(caminho)
    if (req.method !== 'POST' || !rota) throw new ErroHttp(404, 'Não encontrado.')
    const [, estudoId, id, acao] = rota
    const corpo = await lerCorpo(req)
    const estudo = estudos.get(estudoId!)
    if (!estudo) throw new ErroHttp(404, 'Estudo não encontrado.')
    const motor = new Motor(estudo, interprete)

    if (!id) {
      const { entrevista, mensagem } = motor.iniciar()
      await armazem.salvar(entrevista)
      return { id: entrevista.id, mensagem }
    }

    if (ocupadas.has(id)) throw new ErroHttp(409, 'Ainda estou processando a mensagem anterior.')
    ocupadas.add(id)
    try {
      const atual = await armazem.ler(estudo.id, id)
      if (!atual) throw new ErroHttp(404, 'Entrevista não encontrada.')
      if (atual.encerradaEm) throw new ErroHttp(409, 'Esta entrevista já terminou.')
      if (atual.versao !== motor.versao) throw new ErroHttp(409, 'O roteiro mudou depois que esta entrevista começou. Comece outra.')
      const texto = typeof corpo.texto === 'string' ? corpo.texto.trim() : ''
      if (acao === 'mensagens' && !texto) throw new ErroHttp(400, 'Escreva uma resposta.')
      if (texto.length > MAX_CARACTERES) throw new ErroHttp(413, `Use até ${MAX_CARACTERES} caracteres por mensagem.`)
      const { entrevista, mensagem } = acao === 'encerrar' ? motor.encerrar(atual) : await motor.responder(atual, texto)
      await armazem.salvar(entrevista)
      return { mensagem }
    } finally {
      ocupadas.delete(id)
    }
  }

  return createServer(async (req, res) => {
    try {
      const caminho = (req.url ?? '/').split('?')[0]!
      if (req.method === 'GET' && caminho === '/') {
        const html = await readFile(path.join(RAIZ, 'publico', 'index.html'))
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
        return
      }
      const dados = await api(req, caminho)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(dados))
    } catch (erro) {
      const { status, message } = traduzirErro(erro)
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ erro: message }))
    }
  })
}

if (import.meta.main) {
  const demo = process.argv.includes('--demo')
  if (!demo && !process.env.ANTHROPIC_API_KEY) {
    console.warn('Aviso: ANTHROPIC_API_KEY não está definida. Sem outra credencial da Anthropic, a IA não vai responder.')
    console.warn('Crie o arquivo .env a partir do .env.example, ou rode "npm run demo" para ver o fluxo sem IA.')
  }
  const estudos = await carregarEstudos(path.join(RAIZ, 'estudos')).catch((erro: Error) => {
    console.error(erro.message)
    process.exit(1)
  })
  // Entrevistas de demonstração ficam separadas, para nunca se misturarem às reais.
  const armazem = new Armazem(path.join(RAIZ, 'entrevistas', demo ? 'demo' : 'reais'))
  const porta = Number(process.env.PORTA || 3210)
  const servidor = criarServidor(estudos, demo ? new InterpreteDemo() : new InterpreteClaude(), armazem)
  servidor.on('error', (erro: NodeJS.ErrnoException) => {
    if (erro.code !== 'EADDRINUSE') throw erro
    console.error(`A porta ${porta} já está em uso. Feche o outro servidor ou defina PORTA com outro número no .env.`)
    process.exit(1)
  })
  servidor.listen(porta, '127.0.0.1', () => {
    console.log(`Entrevistador em http://localhost:${porta}${demo ? ' (demonstração, sem IA)' : ''}`)
  })
}
