# api-protocolos

API sem estado (Fastify 5 + ioredis) que recebe mensagens de contatos e controla protocolos.
Todo o estado fica no Redis; a atomicidade vem de scripts Lua (`src/lua/`), que o Redis executa um por vez.

- `POST /eventos`: `mensagem` ou `encerramento`. Devolve 200 com corpo vazio só depois de salvar.
- `GET /auditoria?tipo=contatos|protocolos|mensagens[&cursor=N]`: páginas de 2000 registros.
- `GET /health`: devolve `ok`.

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

## Produção

Máquina A (192.168.0.143): Nginx + 2 APIs. Máquina B (192.168.0.135): Redis + 2 APIs.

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

As variáveis `REDIS_HOST` e `REDIS_PASSWORD` são lidas quando o `ecosystem.config.cjs` é carregado,
e o `pm2 save` as guarda. Logs de erro ficam em `logs/api-N.err.log`.

## Limpar a base

Em cada máquina com APIs (a limpeza do Redis só precisa rodar uma vez):

```bash
REDIS_HOST=192.168.0.135 REDIS_PASSWORD=<SENHA> ./scripts/clean-start.sh
```

O script faz `FLUSHALL`, `BGREWRITEAOF` (compacta o AOF) e `pm2 restart all`.
