# api-protocolos

API que recebe mensagens de vários contatos ao mesmo tempo, abre e reutiliza **protocolos de atendimento** e
exporta tudo para auditoria. Foi feita para aguentar carga alta **sem perder nem duplicar dados**.

**Stack:** Node.js 20+ · Fastify 5 · ioredis · Redis 7 (scripts Lua) · Nginx · PM2

---

## Arquitetura

```mermaid
flowchart TB
    C["Cliente / avaliador"] -->|"HTTP :80"| N

    subgraph A["Máquina A · 192.168.0.143"]
        N["Nginx<br/>least_conn + keepalive"]
        A1["api-1 :3001"]
        A2["api-2 :3002"]
    end

    subgraph B["Máquina B · 192.168.0.135"]
        B1["api-1 :3001"]
        B2["api-2 :3002"]
        R[("Redis 7<br/>scripts Lua + AOF")]
    end

    N --> A1 & A2 & B1 & B2
    A1 & A2 & B1 & B2 -->|"EVALSHA (auto-pipelining)"| R
```

<details>
<summary>Versão em texto</summary>

```
                     Cliente / avaliador
                             │ HTTP :80
 ┌───────────────────────────▼──────── Máquina A (192.168.0.143) ─┐
 │  Nginx  (least_conn, keepalive com as APIs)                    │
 │     │                │                                         │
 │  api-1 :3001      api-2 :3002        (PM2, modo fork)          │
 └─────┼────────────────┼─────────────────────────────────────────┘
       │                │          ┌──────────────────────────────┘
       │                │          │  rede interna
 ┌─────┼────────────────┼──────────▼─── Máquina B (192.168.0.135) ─┐
 │     │                │       api-1 :3001     api-2 :3002        │
 │     └────────────────┴───────────┬──────────────┘               │
 │                          Redis 7 :6379                          │
 │                 (estado único + scripts Lua + AOF)              │
 └─────────────────────────────────────────────────────────────────┘
```

</details>

| Componente | Papel |
|---|---|
| **Nginx** | Única porta de entrada. Distribui para a API menos ocupada e reaproveita conexões (keepalive). Se uma API falhar, tenta outra |
| **APIs (4×)** | Sem estado. Validam o JSON, chamam **um** script no Redis e respondem. Qualquer instância atende qualquer requisição |
| **Redis** | Guarda todo o estado e garante a atomicidade. Grava em disco (AOF) para sobreviver a reinícios |
| **PM2** | Mantém as APIs rodando e as reinicia se caírem |

---

## Como funciona

### O Redis é o "escritor único"

O Redis executa **um comando por vez**, e um **script Lua roda inteiro sem interrupção**. Toda a regra de negócio
de um evento ("o contato existe? tem protocolo aberto? grava a mensagem") acontece dentro de **um único script**.
Então, mesmo com quatro APIs recebendo mensagens do mesmo contato ao mesmo tempo, os scripts rodam em fila no Redis.
O primeiro cria o contato e o protocolo, e os seguintes já os encontram prontos. **Sem lock e sem duplicata.**

```
t=0     msg A → api-1    msg B → api-3    msg C → api-2      (paralelo)
        Redis executa A: cria contato 1 + protocolo 1, grava msg
        Redis executa B: contato 1 já existe, protocolo 1 aberto → grava msg
        Redis executa C: idem
t≈1ms   200, 200, 200   →  1 contato, 1 protocolo, 3 mensagens
```

### Caminho de uma requisição

1. **Nginx** repassa para a API menos ocupada (conexão já aberta, sem custo de handshake).
2. **Fastify** valida o body com JSON Schema (inválido → `400`).
3. A API chama `redis.mensagem(...)` ou `redis.encerramento(...)`. O **auto-pipelining** do ioredis agrupa as
   chamadas simultâneas num único envio de rede.
4. O **script Lua** aplica a regra de forma atômica.
5. A API devolve **`200` só depois que o Redis confirmou a gravação**.

Não existe fila assíncrona: o enunciado exige `200` **depois de salvar**, e gravar no Redis já é tão rápido quanto
enfileirar.

### Regras garantidas pelos scripts (`src/lua/`)

| Situação | Resultado |
|---|---|
| Várias mensagens simultâneas de um contato novo | 1 contato e 1 protocolo aberto |
| Mesmo `trace_id` enviado várias vezes (em paralelo ou depois do `200`) | 1 registro, todas as respostas `200`, original preservado (`HSETNX`) |
| Encerramento | Fecha o protocolo aberto. A próxima mensagem abre um protocolo novo, e as antigas continuam no anterior |
| Encerramento reenviado depois da reabertura | `200` sem efeito: o protocolo novo continua aberto |
| Encerramento de contato inexistente ou sem protocolo aberto | `200` sem criar nada |

### Modelo de dados no Redis

| Chave | Tipo | Conteúdo |
|---|---|---|
| `tr` | hash | `trace_id → 1` (idempotência de mensagens e encerramentos) |
| `ct:k` | hash | `chave_contato → contatoId` |
| `ct:i` | hash | `contatoId → JSON do contato` |
| `ab` | hash | `contatoId → protocoloId` aberto |
| `pr` | hash | `protocoloId → JSON do protocolo` |
| `ms` | hash | `mensagemId → JSON da mensagem` |
| `seq:ct`, `seq:pr`, `seq:ms` | string | Sequências de IDs (`INCR`) |

Os registros já ficam salvos **como JSON**, e a auditoria só concatena strings, sem fazer parse.

### Proteções sob carga

- **Guard de sobrecarga:** se uma instância tiver mais de `MAX_EM_VOO` (padrão 5000) requisições esperando o Redis,
  responde `503` na hora, sem alterar o estado. A memória nunca cresce sem limite.
- **Nunca `500`:** erros do cliente mantêm o status (`400`, `413`, `415`), e qualquer erro interno vira `503`.
- **Failover no Nginx:** se uma API falhar, a requisição vai para outra. Isso é seguro porque os scripts são
  idempotentes pelo `trace_id`.
- **Durabilidade:** Redis com AOF (`appendfsync everysec`), `noeviction` e sem snapshots RDB, para evitar *fork*
  sob carga.

---

## Endpoints

### `POST /eventos`

```json
{ "tipo": "mensagem", "trace_id": "8b5f195d-...", "chave_contato": "contato-42", "texto": "Olá!" }
```
```json
{ "tipo": "encerramento", "trace_id": "ccbb46a9-...", "chave_contato": "contato-42" }
```

Devolve `200` com o corpo vazio depois de gravar.

### `GET /auditoria?tipo=contatos|protocolos|mensagens[&cursor=N]`

```json
{ "registros": [ { "id": "1", "chave_contato": "contato-42" } ], "proximo_cursor": "2000" }
```

| Tipo | Campos |
|---|---|
| `contatos` | `id`, `chave_contato` |
| `protocolos` | `id`, `contato_id`, `status` (`aberto` / `fechado`) |
| `mensagens` | `id`, `trace_id`, `protocolo_id`, `texto` |

Páginas de 2000 registros. O cursor é o último ID entregue, e a última página devolve `proximo_cursor: null`.

### `GET /health`

Devolve `ok`.

---

## Estrutura

```
src/
  server.js          rotas, validação, guard de sobrecarga, tratamento de erros
  redis.js           conexão (auto-pipelining) e registro dos scripts Lua
  keys.js            nomes das chaves do Redis
  lua/mensagem.lua   regra da mensagem (atômica)
  lua/encerramento.lua
infra/
  nginx.conf         configuração do Nginx (máquina A)
  redis.conf.snippet ajustes do Redis (máquina B)
scripts/
  cenarios.js        testes das regras do enunciado
  carga.js           carga com verificação de corretude (Node)
  auditoria.js       percorre a auditoria e checa os invariantes
  clean-start.sh     limpa a base e reinicia as APIs
tests/
  carga.js           teste de carga com taxa fixa (k6)
ecosystem.config.cjs PM2: 2 instâncias por máquina (portas 3001 e 3002)
```

---

## Rodar localmente

```bash
docker run -d --name redis -p 6379:6379 redis:7
npm ci
PORT=3001 npm start
```

Testes (limpe o Redis antes de cada um):

```bash
docker exec redis redis-cli FLUSHALL
BASE=http://127.0.0.1:3001 node scripts/cenarios.js

docker exec redis redis-cli FLUSHALL
BASE=http://127.0.0.1:3001 node scripts/carga.js
```

---

## Produção

**Máquina A** (192.168.0.143): Nginx + 2 APIs. **Máquina B** (192.168.0.135): Redis + 2 APIs.

1. **Máquina B**: instale o Redis 7, acrescente `infra/redis.conf.snippet` ao `redis.conf`
   (troque `<SENHA>`) e reinicie o Redis.
2. **Nas duas máquinas**: Node 20+ e PM2 (`npm i -g pm2`), depois:

   ```bash
   git clone <repositório> /opt/api
   cd /opt/api && npm ci --omit=dev
   ```

3. **Máquina A**:

   ```bash
   cd /opt/api
   REDIS_HOST=192.168.0.135 REDIS_PASSWORD=<SENHA> pm2 start ecosystem.config.cjs
   pm2 save && pm2 startup
   sudo cp infra/nginx.conf /etc/nginx/nginx.conf && sudo nginx -t && sudo systemctl reload nginx
   ```

4. **Máquina B**:

   ```bash
   cd /opt/api
   REDIS_HOST=127.0.0.1 REDIS_PASSWORD=<SENHA> pm2 start ecosystem.config.cjs
   pm2 save && pm2 startup
   ```

As variáveis `REDIS_HOST` e `REDIS_PASSWORD` são lidas quando o `ecosystem.config.cjs` é carregado, e o
`pm2 save` as guarda. Os logs de erro ficam em `logs/api-N.err.log`.

### Limpar a base

Em cada máquina com APIs (a limpeza do Redis só precisa rodar uma vez):

```bash
REDIS_HOST=192.168.0.135 REDIS_PASSWORD=<SENHA> ./scripts/clean-start.sh
```

O script faz `FLUSHALL`, `BGREWRITEAOF` (compacta o AOF) e `pm2 restart all`.

---

## Teste de carga (k6)

Taxa fixa de requisições por 60 s:

```bash
k6 run -e BASE=http://192.168.0.143 -e RATE=1000 tests/carga.js
```

Rode o k6 **fora** das máquinas da API, para não disputar CPU com elas.
