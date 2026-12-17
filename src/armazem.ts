import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Entrevista } from './motor.ts'

const ID = /^[0-9a-f-]{36}$/

/** Guarda cada entrevista num arquivo JSON local, dentro da pasta do estudo. */
export class Armazem {
  readonly #raiz: string

  constructor(raiz: string) {
    this.#raiz = raiz
  }

  async salvar(e: Entrevista): Promise<void> {
    const pasta = path.join(this.#raiz, e.estudoId)
    await mkdir(pasta, { recursive: true })
    // Antes do aceite ninguém autorizou guardar nada: as falas da pessoa não vão para o disco.
    const transcricao =
      e.status === 'recusada'
        ? []
        : e.status === 'consentimento'
          ? e.transcricao.filter((f) => f.quem === 'agente')
          : e.transcricao
    const dados = { ...e, transcricao }
    const destino = path.join(pasta, `${e.id}.json`)
    await writeFile(`${destino}.tmp`, JSON.stringify(dados, null, 2))
    await rename(`${destino}.tmp`, destino)
  }

  async ler(estudoId: string, id: string): Promise<Entrevista | null> {
    if (!ID.test(id)) return null
    try {
      return JSON.parse(await readFile(path.join(this.#raiz, estudoId, `${id}.json`), 'utf8'))
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw erro
    }
  }

  async listar(estudoId: string): Promise<Entrevista[]> {
    const pasta = path.join(this.#raiz, estudoId)
    const nomes = await readdir(pasta).catch((erro: NodeJS.ErrnoException) => {
      if (erro.code === 'ENOENT') return []
      throw erro
    })
    const lidas = await Promise.all(
      nomes.filter((n) => n.endsWith('.json')).map((n) => this.ler(estudoId, n.slice(0, -5))),
    )
    return lidas.filter((e) => e !== null).sort((a, b) => a.iniciadaEm.localeCompare(b.iniciadaEm))
  }
}
