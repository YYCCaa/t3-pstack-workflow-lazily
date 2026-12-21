export function codexEvents(model, id, item) {
  const response = { id, object: 'response', model, status: 'completed', output: [item] }
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ].map(data => 'event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n').join('')
}

export function geminiEvents(modelVersion, ...parts) {
  const candidate = { index: 0, content: { role: 'model', parts }, finishReason: 'STOP' }
  return 'data: ' + JSON.stringify({ modelVersion, candidates: [candidate] }) + '\n\n'
}
