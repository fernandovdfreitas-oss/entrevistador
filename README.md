# Entrevistador

Agente de IA que conduz entrevistas de pesquisa em português. A mesma base serve para conversa com usuários de uma política pública, pesquisa de opinião ou pesquisa com clientes: cada pesquisa é um arquivo em `estudos/`, sem mudar código.

## Como funciona

O código controla o roteiro: texto exato das perguntas, ordem, pulos e sorteio das opções. A IA só interpreta as respostas, tira dúvidas e aprofunda quando o estudo permite. Assim, perguntas fechadas chegam idênticas a todos e nenhum tópico é esquecido.

- **Dois modos.** `conversa` usa transições naturais. `questionario` usa transições fixas, iguais para todos.
- **Três tipos de pergunta.** `aberta` (com ou sem aprofundamento), `escolha` e `escala` (de 0 a 10, no máximo). "Não sei" e "Prefiro não responder" são registrados separadamente.
- **Cuidados.** O agente avisa que é uma IA e só começa com um aceite claro. A pessoa pode pular ou parar. Relato de risco aciona um texto de apoio fixo. O que a pessoa diz antes de aceitar não é guardado.

## Usar

Requer Node 24 ou mais novo.

```
npm install
npm run demo
```

`npm run demo` abre em http://localhost:3210 sem IA, com regras simples, só para ver o fluxo.

Para usar a IA, copie `.env.example` para `.env`, preencha `ANTHROPIC_API_KEY` e rode `npm start`. O modelo padrão é `claude-sonnet-5-5`; troque com `MODELO`. Se o modelo recusar uma mensagem por filtro de segurança, a API tenta outro automaticamente.

```
npm run exportar bilhete-unico
npm test
```

Para ver o agente com participantes difíceis simulados por IA (monossilábico, provocador, desconfiado e outros), rode `npm run simular bilhete-unico`. Cada rodada completa faz dezenas de chamadas pagas à API. As conversas ficam separadas, em `entrevistas/simuladas/`.

A exportação gera um CSV em `exportacoes/`, uma linha por entrevista, incluindo recusadas e interrompidas (veja a coluna `status`). Use `npm run exportar bilhete-unico -- --demo` para as entrevistas de demonstração.

## Criar uma pesquisa

Copie um arquivo de `estudos/`, troque o `id` e edite. Reinicie o programa para valer; se algo estiver errado, ele explica ao iniciar. Entrevistas em andamento não continuam com o roteiro novo, e a coluna `roteiro` da planilha mostra qual versão cada pessoa respondeu.

- `bilhete-unico.yaml`: conversa com usuários de uma política pública.
- `opiniao-eleitoral.yaml`: questionário de opinião, com cidade e candidaturas fictícias.

## Limites

- O agente conduz a entrevista, mas não escolhe quem responde. Resultado representativo depende de amostra, cotas e ponderação, que estão fora deste projeto.
- Pesquisa eleitoral real no Brasil tem regras próprias, como o registro na Justiça Eleitoral.
- As entrevistas ficam em arquivos locais sem criptografia e o servidor só aceita conexões desta máquina. Antes de ouvir pessoas reais, é preciso definir hospedagem, controle de acesso, prazo de guarda e base legal (LGPD).

## Voz

O motor (`src/motor.ts`) recebe e devolve texto. Um canal de voz transcreve a fala, chama `responder` e lê em voz alta o `texto` e as `opcoes` devolvidos.
