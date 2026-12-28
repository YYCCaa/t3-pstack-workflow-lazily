export function* commands(source, powershell, lookup) {
  source = source.replaceAll('\r\n', '\n')
  const operator = /(?:\d|\*)?>>?(?:&\d)?|<<-?|&&?|\|\|?|[;(){}\n]/y
  const dotnet = /\[(?:system\.)?io\.\w+\]::\w+\s*\([^)\n]*\)/iy
  const assign = /\$([a-z_]\w*)[ \t]*=[ \t]*/iy
  const reference = /\$(?:\{(\w+)\}|(\w+))(?=[\\/"'\s;&|><(){}]|$)/y
  const joinPath = /\([ \t]*Join-Path[ \t]+/iy
  const escape = powershell ? '`' : '\\'
  let i = 0
  function word(expand = true) {
    let value = '', quote
    while (i < source.length) {
      const ch = source[i]
      if (ch === '$' && quote !== "'" && ((!value && expand) || /^[a-z_]\w*=$/i.test(value))) {
        reference.lastIndex = i
        const match = reference.exec(source)
        if (match) {
          value += lookup?.(match[1] ?? match[2]) ?? match[0]
          i = reference.lastIndex
          continue
        }
      }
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

  function joinedPath() {
    if (!powershell || source[i] !== '(') return
    joinPath.lastIndex = i
    if (!joinPath.test(source)) return
    const start = i
    i = joinPath.lastIndex
    const parent = word()
    while (/[ \t]/.test(source[i])) i++
    const child = word()
    while (/[ \t]/.test(source[i])) i++
    if (parent && child && source[i] === ')') {
      i++
      return parent + '/' + child
    }
    i = start
  }

  let words = [], outputs = [], input, inputFile, assignment, skip = 0, invoke = false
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
    if (powershell && !words.length && !assignment && source[i] === '$') {
      assign.lastIndex = i
      const match = assign.exec(source)
      if (match) {
        i = assign.lastIndex
        assignment = { name: match[1], literal: /['"$]/.test(source[i]) }
        continue
      }
    }
    const path = joinedPath()
    if (path) {
      if (assignment && !words.length) assignment.literal = true
      words.push(path)
      continue
    }
    operator.lastIndex = i
    const op = operator.exec(source)?.[0]
    if (!op) {
      if (source[i] === '<') {
        i++
        while (/[ \t]/.test(source[i])) i++
        inputFile = word()
        continue
      }
      dotnet.lastIndex = i
      const call = dotnet.exec(source)
      if (call) i = dotnet.lastIndex
      words.push(call?.[0] ?? word(words.length > 0 || !!assignment || invoke))
      continue
    }
    i += op.length
    if (op.startsWith('<<')) {
      while (/[ \t]/.test(source[i])) i++
      const marker = word(false)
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
        outputs.push(joinedPath() ?? word())
      }
    } else {
      yield { words, outputs, input, inputFile, op, assignment }
      inputFile = op === '|' && /^(?:cat|get-content)$/i.test(words[0]) ? words.slice(1).at(-1) ?? inputFile : undefined
      if (op === '\n' && skip) { i = skip; skip = 0 }
      if (op !== '|' || (words.length && words.join(' ') !== 'cat')) input = undefined
      invoke = powershell && op === '&'
      words = []
      outputs = []
      assignment = undefined
    }
  }
  yield { words, outputs, input, inputFile, assignment }
}
