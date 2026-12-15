// PM2: duas instâncias da API por máquina (modo fork), portas 3001 e 3002.
const app = (n, port) => ({
  name: `api-${n}`,
  script: 'src/server.js',
  exec_mode: 'fork',
  instances: 1,
  node_args: '--max-old-space-size=512 --max-semi-space-size=32',
  env: {
    NODE_ENV: 'production',
    PORT: port,
    REDIS_HOST: process.env.REDIS_HOST || '127.0.0.1',
    REDIS_PASSWORD: process.env.REDIS_PASSWORD || '',
  },
  autorestart: true,
  restart_delay: 0,
  max_memory_restart: '700M',
  wait_ready: true,
  listen_timeout: 10000,
  kill_timeout: 5000,
  out_file: '/dev/null',
  error_file: `logs/api-${n}.err.log`,
});

module.exports = { apps: [app(1, 3001), app(2, 3002)] };
