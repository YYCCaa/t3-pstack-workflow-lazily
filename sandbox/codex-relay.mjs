import { args } from './codex-wire.mjs'
import { serve } from './relay.mjs'

await serve(path => path === '/v1/responses' && path, origin => ({
  args: [...args, '-c', 'model_provider="private"',
    '-c', 'model_providers.private={name="private",base_url="' + origin + '/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}'],
}))
