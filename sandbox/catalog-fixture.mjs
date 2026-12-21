// T3 0.1.16 subscription catalogs. Production reads the instance snapshot on every request.
export const gpt = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol',
  'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna']
export const gemini = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen',
  'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'claude-opus-5-5', 'claude-sonnet-5-5']
export const catalog = [
  ["claude-opus-5-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
  ["claude-opus-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
  ["claude-opus-4-8",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
  ["claude-opus-4-7",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["fastMode",[false,true]]]],
  ["claude-opus-4-6",[["effort",["low","medium","high","max","ultrathink"]],["fastMode",[false,true]],["contextWindow",["200k","1m"]]]],
  ["claude-opus-4-5",[["effort",["low","medium","high","max"]],["fastMode",[false,true]]]],
  ["claude-sonnet-5-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
  ["claude-sonnet-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]]]],
  ["claude-sonnet-4-6",[["effort",["low","medium","high","max","ultrathink"]],["contextWindow",["200k","1m"]]]],
  ["claude-haiku-5-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
  ["claude-haiku-4-5",[["thinking",[false,true]]]],
  ["claude-fable-5-2",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]],["fastMode",[false,true]]]],
  ["claude-fable-5-1",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
  ["claude-fable-5",[["effort",["low","medium","high","xhigh","max","ultrathink"]],["ultracode",[false,true]]]],
]
