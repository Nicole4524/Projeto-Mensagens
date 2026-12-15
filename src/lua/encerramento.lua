-- KEYS: 1 tr | 2 ct:k | 3 ab | 4 pr ; ARGV: trace, chave
local trace, chave = ARGV[1], ARGV[2]
if redis.call('HSETNX', KEYS[1], trace, 1) == 0 then return 0 end
local cid = redis.call('HGET', KEYS[2], chave)
if not cid then return 1 end
local pid = redis.call('HGET', KEYS[3], cid)
if not pid then return 1 end
redis.call('HDEL', KEYS[3], cid)
redis.call('HSET', KEYS[4], pid, cjson.encode({ id = pid, contato_id = cid, status = 'fechado' }))
return 1
