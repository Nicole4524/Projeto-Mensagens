-- Vários eventos numa ida só, na ordem de chegada. Mesmas regras de mensagem.lua e encerramento.lua.
-- KEYS: 1 tr | 2 ct:k | 3 ct:i | 4 ab | 5 pr | 6 ms | 7 seq:ct | 8 seq:pr | 9 seq:ms ; ARGV: (tipo, trace, chave, texto) por evento
for i = 1, #ARGV, 4 do
  local tipo, trace, chave, texto = ARGV[i], ARGV[i + 1], ARGV[i + 2], ARGV[i + 3]
  if redis.call('HSETNX', KEYS[1], trace, 1) == 1 then
    local cid = redis.call('HGET', KEYS[2], chave)
    if tipo == 'mensagem' then
      if not cid then
        cid = tostring(redis.call('INCR', KEYS[7]))
        redis.call('HSET', KEYS[2], chave, cid)
        redis.call('HSET', KEYS[3], cid, cjson.encode({ id = cid, chave_contato = chave }))
      end
      local pid = redis.call('HGET', KEYS[4], cid)
      if not pid then
        pid = tostring(redis.call('INCR', KEYS[8]))
        redis.call('HSET', KEYS[4], cid, pid)
        redis.call('HSET', KEYS[5], pid, cjson.encode({ id = pid, contato_id = cid, status = 'aberto' }))
      end
      local mid = tostring(redis.call('INCR', KEYS[9]))
      redis.call('HSET', KEYS[6], mid, cjson.encode({ id = mid, trace_id = trace, protocolo_id = pid, texto = texto }))
    elseif cid then
      local pid = redis.call('HGET', KEYS[4], cid)
      if pid then
        redis.call('HDEL', KEYS[4], cid)
        redis.call('HSET', KEYS[5], pid, cjson.encode({ id = pid, contato_id = cid, status = 'fechado' }))
      end
    end
  end
end
return 1
