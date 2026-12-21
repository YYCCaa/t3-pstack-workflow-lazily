import { serve } from './relay.mjs'

function route(path) {
  const model = /^\/v1beta\/models\/([\w.-]+):streamGenerateContent\?alt=sse$/.exec(path)?.[1]
  // agy asks Flash Lite for a session title. Never forward that request.
  return model !== 'gemini-3.1-flash-lite' && model
}

await serve(route, origin => ({
  args: ['acp', '--include-default-customizations=false', '--disable-telemetry'],
  env: { ...process.env, GEMINI_API_KEY: 'offline-test-placeholder', GOOGLE_GEMINI_BASE_URL: origin },
}))
