export function* commands(source, powershell) {
  source = source.replaceAll('\r\n', '\n')
  const operator = /(?:\d|\*)?>>?(?:&\d)?|<<-?|&&?|\|\|?|[;(){}\n]/y
  const dotnet = /\[(?:system\.)?io\.\w+\]::\w+\s*\([^)\n]*\)/iy
  const escape = powershell ? '`' : '\\'
  let i = 0
  function word() {
    let value = '', quote
    while (i < source.length) {
      const ch = source[i]
      if (ch === '$' && source[i + 1] === '{') {
        const end = source.indexOf('}', i + 2)
        if (end > 0) {
          value += source.slice(i, end + 1)
          i = end + 1
          continue
        }
      }
      if (!quote && /[\s;&|><(){}]/.test(ch)) break
      i++
      if (ch === quote) {
        if (powershell && source[i] === quote) value += source[i++]
        else quote = undefined
      } else if (!quote && /['"]/.test(ch)) quote = ch
      else if (ch === escape && quote !== "'" && i < source.length &&
          (powershell || (quote ? /["\\$`\n]/ : /[\s;&|><(){}'"\\#]/).test(source[i]))) {
        if (source[i] !== '\n') value += source[i]
        i++
      } else value += ch
    }
    return value
  }

  let words = [], outputs = [], input, skip = 0
  while (i < source.length) {
    if (/[^\S\n]/.test(source[i])) { i++; continue }
    if (source[i] === '#') {
      const end = source.indexOf('\n', i)
      i = end < 0 ? source.length : end
      continue
    }
    if (source[i] === '@' && /['"]/.test(source[i + 1]) && source[i + 2] === '\n') {
      const end = source.indexOf('\n' + source[i + 1] + '@', i + 2)
      input = source.slice(i + 3, end < 0 ? source.length : end)
      i = end < 0 ? source.length : end + 3
      continue
    }
    operator.lastIndex = i
    const op = operator.exec(source)?.[0]
    if (!op) {
      if (source[i] === '<') {
        i++
        while (/[ \t]/.test(source[i])) i++
        word()
        continue
      }
      dotnet.lastIndex = i
      const call = dotnet.exec(source)
      if (call) i = dotnet.lastIndex
      words.push(call?.[0] ?? word())
      continue
    }
    i += op.length
    if (op.startsWith('<<')) {
      while (/[ \t]/.test(source[i])) i++
      const marker = word()
      const start = skip || source.indexOf('\n', i) + 1
      if (!start || !marker) continue
      let end = start
      while (end < source.length) {
        const next = source.indexOf('\n', end)
        const line = source.slice(end, next < 0 ? source.length : next)
        if ((op === '<<-' ? line.replace(/^\t+/, '') : line) === marker) break
        end += line.length + 1
      }
      input = source.slice(start, end)
      skip = source.indexOf('\n', end) + 1 || source.length
    } else if (op.includes('>')) {
      if (!op.includes('&')) {
        while (/[ \t]/.test(source[i])) i++
        outputs.push(word())
      }
    } else {
      yield { words, outputs, input, op }
      if (op === '\n' && skip) { i = skip; skip = 0 }
      if (op !== '|' || (words.length && words.join(' ') !== 'cat')) input = undefined
      words = []
      outputs = []
    }
  }
  yield { words, outputs, input }
}
