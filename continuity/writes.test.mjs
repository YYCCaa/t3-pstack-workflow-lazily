import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { pretool } from './pretool.mjs'
import { pickSource } from './homes.mjs'
import { store } from './store.mjs'
import { writes } from './writes.mjs'

test('shells can use the system home and temp directories without HOME or TMPDIR', () => {
  delete process.env.HOME
  delete process.env.TMPDIR
  for (const [tool, command, destination] of [
    ['Bash', 'echo x > "$TMPDIR/d.patch"', join(tmpdir(), 'd.patch')],
    ['PowerShell', 'echo x > $HOME/notes.txt', join(homedir(), 'notes.txt')],
    ['PowerShell', 'echo x > $other/notes.txt', resolve('C:/repo')],
  ]) assert.deepEqual(writes(tool, {}, command, 'C:/repo'), [destination], command)
})

test('provider tools and shells respect the destination of each write', async t => {
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'write paths-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  Object.assign(process.env, { USERPROFILE: home, HOME: home, T3CODE_HOME: home, T3CODE_THREAD_ID: 'parent' })
  const repo = join(home, 'repo')
  const bare = join(home, 'project')
  const git = (...args) => execFileSync('git', args, { windowsHide: true, stdio: 'pipe' })
  git('init', '-b', 'base', repo)
  git('-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base')
  git('clone', '--bare', repo, join(bare, '.git'))
  const tree = join(bare, 'worktrees', 'feature')
  git('-C', bare, 'worktree', 'add', '-b', 'feature', tree)
  const state = join(home, '.local/state/t3-pstack/continuity')
  const task = store(state, 'parent').begin({ goal: 'test', cwd: repo })
  pickSource(repo, { thread: 'parent', branch: 'base' })
  const notes = join(repo, '.audit/poteto', task.id)
  mkdirSync(notes, { recursive: true })
  symlinkSync(tree, join(notes, 'link'), 'junction')
  const check = async (provider, name, args, cwd = repo, extra = {}) => {
    const payload = provider === 'antigravity' ? { toolCall: { name, args } } : { tool_name: name, tool_input: args }
    const r = await pretool(provider, JSON.stringify({ ...payload, cwd, ...extra }))
    return r.reason ?? r.hookSpecificOutput?.permissionDecisionReason
  }
  const refusal = /orchestrator.*production code.*context window.*delegate_task.*implementation.*\.audit/i
  const bash = (command, cwd) => check('claude', 'Bash', { command }, cwd)
  const plan = '.audit/poteto/x/plan.md'
  Object.assign(process.env, { TMPDIR: home, TMP: home, TEMP: home })
  const body = "don't run these\n> quoted line\nrm old code\nmkdir later"
  const cases = [
    ['PowerShell', 'Remove-Item -Recurse -Force $env:TEMP\\s -ErrorAction SilentlyContinue', '../s'],
    ['PowerShell', 'mkdir .audit\\poteto\\x\\e -EA 0', '.audit/poteto/x/e'],
    ['PowerShell', 'Copy-Item a $env:TEMP\\b -ErrorAction Stop', '../b'],
    ...'WarningAction WA InformationAction ProgressAction ErrorVariable EV WarningVariable WV InformationVariable OutVariable OV OutBuffer OB PipelineVariable PV'
      .split(' ').map(flag => ['PowerShell', 'Remove-Item ../s -' + flag + ' value', '../s']),
    ['PowerShell', 'Remove-Item -EA:Stop src/a.js', 'src/a.js'],
    ...['iv v', 'infa Stop', 'proga Continue'].map(option =>
      ['PowerShell', 'Remove-Item $env:TEMP\\x -' + option, '../x']),
    ['PowerShell', '$null = New-Item -ItemType File src/x.ts', 'src/x.ts'],
    ['PowerShell', '$r = Copy-Item a src/b -PassThru', 'src/b'],
    ['PowerShell', '$x = Get-Content src/a.js'],
    ['PowerShell', '$x = git status --short'],
    ['PowerShell', '$x = "rm src/a.js"'],
    ['PowerShell', '$x = "rm"'],
    ['PowerShell', '$f = ".audit\\poteto\\x\\b.md"; Set-Content $f x', '.audit/poteto/x/b.md'],
    ['PowerShell', '$p = "src/a.js"; Set-Content $p x', 'src/a.js'],
    ['PowerShell', "$d='.audit/poteto/x'; $f = Join-Path $D plan.md; Set-Content $f x", plan],
    ['PowerShell', 'Set-Content (Join-Path $env:TEMP "a b") x', '../a b'],
    ['PowerShell', '$d = ".audit/poteto/x"; $n = "plan.md"; echo x > (Join-Path $d $n)', plan],
    ['PowerShell', '$d = ".audit/poteto/x"; foreach ($d in $dirs) { Set-Content $d x }', '.'],
    ['PowerShell', '$d = ".audit/poteto/x"; $f = (Join-Path $d plan.md); echo x > $f', plan],
    ['PowerShell', '$f = "a"; $f = Get-Location; Set-Content $f x', '.'],
    ['PowerShell', '$f = "a"; $f = (Get-Date); Set-Content $f x', '.'],
    ['PowerShell', '$f = "a" | Resolve-Path; Set-Content $f x', '.'],
    ['PowerShell', "$d = 'src'; Set-Content '$d/a.js' x", '.'],
    ['PowerShell', 'Set-Content (Join-Path $unknown x) y', '.'],
    ['Bash', 'D=.audit/poteto/x; echo a > "$D/b.md"', '.audit/poteto/x/b.md'],
    ['Bash', 'export D=.audit/poteto/x; F="${D}/plan.md"; echo a > "$F"', plan],
    ['Bash', 'D=src; (D=.audit/poteto/x; echo x > "$D/plan.md"); touch $D/a.js', plan, 'src/a.js'],
    ['Bash', 'D=src; D=$(pwd); touch "$D/a.js"', '.'],
    ['Bash', 'D=src; for D in a b; do touch "$D"; done', '.'],
    ['Bash', 'D=src; D=other echo x; touch "$D/a.js"', 'src/a.js'],
    ['Bash', 'D=src; cd sub; touch "$D/a.js"', 'sub/src/a.js'],
    ['Bash', 'D=src; touch "$d/a.js"', '.'],
    ['Bash', "D=src; F='$D/a.js'; touch \"$F\"", '.'],
    ['Bash', 'perl -Ilib t/x.t'],
    ['Bash', 'perl -MList::Util -e "print 1"'],
    ['Bash', 'perl -e "print 1" -- -i'],
    ['Bash', "sed -e 's/a/i/' src/a.js"],
    ['Bash', "sed -finput.sed src/a.js"],
    ['Bash', "sed -e '-i' src/a.js"],
    ['Bash', "perl -Ilib -pi -e 's/a/b/' src/a.js", 'src/a.js'],
    ...['-0pi', '-0777pi', '-012ni', '-p0i'].map(flag =>
      ['Bash', "perl " + flag + " -e 's/a/b/s' src/a.js", 'src/a.js']),
    ['Bash', "perl -I lib -pi -e 's/a/b/' src/a.js", 'src/a.js'],
    ['Bash', "perl -E 's/a/b/' -pi src/a.js", 'src/a.js'],
    ['Bash', "perl -E '-i' src/a.js"],
    ['Bash', "sed -bi 's/a/b/' src/a.js", 'src/a.js'],
    ['Bash', "sed -ci 's/a/b/' src/a.js", 'src/a.js'],
    ['Bash', "sed --in-place=.bak 's/a/b/' src/a.js", 'src/a.js'],
    ['Bash', "sed -ni 's/a/b/p' src/a.js", 'src/a.js'],
    ...['-i', '-pi', '-ni', '-i.bak'].map(flag => ['Bash', 'perl ' + flag + ' -e "s/a/b/" src/a.js', 'src/a.js']),
    ['PowerShell', 'New-Item -ItemType Directory -Force .audit\\poteto\\x\\evidence', '.audit/poteto/x/evidence'],
    ['PowerShell', 'New-Item -Path .audit/poteto/x -Name plan.md -Type File', plan],
    ['PowerShell', 'ni -ItemT:File -Pa:.audit/poteto/x -Na:plan.md', plan],
    ['PowerShell', 'Set-Content -Encoding utf8 src\\a.js "code"', 'src/a.js'],
    ['PowerShell', 'Set-Content -Enc:utf8 -Lit:src/a.js -Val:code', 'src/a.js'],
    ['PowerShell', 'Out-File -Encoding utf8 src\\a.js', 'src/a.js'],
    ['PowerShell', 'Out-File -Width 120 -FileP:src/a.js', 'src/a.js'],
    ['PowerShell', 'Copy-Item -Filter *.js -Path src -Dest:.audit/poteto/x/plan.md', plan],
    ['PowerShell', 'pwsh -NoProfile -Command "Set-Content f x"', 'f'],
    ['Bash', 'patch -p1 < x.diff', '.'],
    ['Bash', 'patch --dry-run -p1 < x.diff'],
    ['Bash', 'curl -o src/file https://example.org', 'src/file'],
    ['Bash', 'curl https://example.org --output src/file', 'src/file'],
    ['PowerShell', 'Invoke-WebRequest https://example.org -OutFile src/file', 'src/file'],
    ['PowerShell', 'iwr -Uri https://example.org -OutF:src/file', 'src/file'],
    ['Bash', 'echo x > "$TMPDIR/d.patch"', '../d.patch'],
    ['PowerShell', 'echo x | Out-File $env:TEMP\\x.txt', '../x.txt'],
    ['Bash', 'echo x > ~/notes.txt', '../notes.txt'],
    ...['HOME', 'TMPDIR', 'TMP', 'TEMP', 'env:TEMP', 'env:TMP', 'env:USERPROFILE'].flatMap(name =>
      ['$' + name, '$' + '{' + name + '}'].map(prefix =>
        [name.startsWith('env:') ? 'PowerShell' : 'Bash', 'echo x > ' + prefix + '/notes.txt', '../notes.txt'])),
    ['Bash', 'echo x > "$UNKNOWN/d.patch"', '.'],
    ['Bash', 'rg -i eslint .'],
    ['Bash', 'grep -w ruff pyproject.toml'],
    ['Bash', 'black --version'],
    ['Bash', 'rustfmt --version'],
    ['Bash', 'curl https://example.org'],
    ['Bash', 'curl -o - https://example.org'],
    ['Bash', 'curl --output=/dev/null https://example.org'],
    ['PowerShell', 'Set-Content -Encoding:utf8 -Value hello -Path:src/a.js', 'src/a.js'],
    ['PowerShell', 'Invoke-WebRequest https://example.org'],
    ['Bash', 'git clean -fd -- leftover'],
    ...['npx', 'pnpm exec', 'pnpm dlx', 'yarn', 'bunx'].map(runner =>
      ['Bash', runner + ' prettier --write src/a.js', 'src/a.js']),
    ['Bash', 'uv run ruff format src/a.py', 'src/a.py'],
    ['Bash', 'python -m black src/a.py', 'src/a.py'],
    ['Bash', `cat > ${plan} <<'EOF'\n${body}\nEOF`, plan],
    ['PowerShell', `@'\n${body}\n'@ | Set-Content ${plan}`, plan],
    ['Bash', "python - <<'EOF'\nopen('src/a.py','w').write('x')\nEOF", 'src/a.py'],
    ['exec_command', "python3 - <<'EOF'\np=Path('src/a.py')\np.write_text('x')\nEOF", 'src/a.py'],
    ['run_command', "@'\r\nrequire('fs').writeFileSync('src/a.js', 'x')\r\n'@ | node -", 'src/a.js'],
    ['PowerShell', '@"\nSet-Content src/a.js x\n"@ | pwsh -Command -', 'src/a.js'],
    ['Bash', "ruby <<-END\n\tFile.write('src/a.rb', 'x')\n\tEND", 'src/a.rb'],
    ['Bash', "bash <<EOF\ncd src && rm a.js\nEOF\nrm b.js", 'src/a.js', 'b.js'],
    ['PowerShell', "@'\nrm src/a.js\n'@ | sh", 'src/a.js'],
    ['Bash', "cat <<'PY' | python3 -\nopen('src/a.py','w')\nPY", 'src/a.py'],
    ['PowerShell', "@'\nopen('src/a.py','w')\n'@ | python -", 'src/a.py'],
    ['Bash', 'for f in src/*.js; do sed -i s/a/b/ $f; done', '.'],
    ['Bash', 'if true; then ! rm src/a; else { touch src/b; }; fi', 'src/a', 'src/b'],
    ['exec_command', 'CI=1 npm install', '.'],
    ['Bash', 'env FOO="a b" CI=1 npm install --prefix src', 'src'],
    ['Bash', 'env -i CI=1 npm install', '.'],
    ['run_command', 'Get-ChildItem src | ForEach-Object { Set-Content $_ "x" }', '.'],
    ['Bash', '(cd src && rm a.js); touch b.js', 'src/a.js', 'b.js'],
    ['Bash', "sed -i 's/a/b/' src/a.js src/b.js", 'src/a.js', 'src/b.js'],
    ['Bash', `sed -i -e 's/a/b/' src/a.js ${plan}`, 'src/a.js', plan],
    ['Bash', 'touch src/a\\ b.js # rm b', 'src/a b.js'],
    ['PowerShell', 'Set-Content "src\\" x; rm b', 'src', 'b'],
    ['Bash', 'git status # a > b'],
    ['Bash', "python check.py <<EOF\nopen('example','w')\nEOF"],
    ['Bash', "sh check.sh <<EOF\nrm example\nEOF"],
    ['Bash', 'git log --oneline | head -20'],
    ['Bash', 'rg "a \\" > b; rm file" src'],
    ['Bash', 'for f in src/*.js; do sed -n 1p "$f"; done'],
    ['PowerShell', 'Get-ChildItem src | ForEach-Object { Get-Content $_ }'],
    ['exec_command', "python - <<'EOF'\nprint(open('src/a.py').read())\nEOF"],
    ['run_command', "@'\nrm old\n'@ | Write-Output"],
  ]
  for (const [tool, command, ...files] of cases) await t.test(command, async () => {
    const reason = tool === 'exec_command' ? await check('codex', tool, { cmd: command }) :
      tool === 'run_command' ? await check('antigravity', tool, { CommandLine: command, Cwd: repo }) :
        await check('claude', tool, { command })
    const production = files.find(file => !file.startsWith('.audit/poteto/') && !file.startsWith('../'))
    if (production) {
      assert.match(reason, refusal)
      assert.ok(reason.includes(join(repo, production)))
    } else assert.equal(reason, undefined)
    assert.deepEqual(writes(tool, {}, command, repo), files.map(file => join(repo, file)))
  })
  if (process.platform === 'win32') for (const [provider, command, shell, denied] of [
    ['codex', 'Write-Output "a `" > b"', undefined, false],
    ['codex', 'Write-Output "src\\"; rm b', undefined, true],
    ['codex', 'Write-Output "src\\"; rm b', 'bash', false],
    ['codex', 'Write-Output "a `" > b"', 'pwsh', false],
    ['claude', 'rg "a \\" > b" src', undefined, false],
  ]) await t.test(provider + ' Bash ' + command + ' ' + shell, async () => {
    const reason = await check(provider, 'Bash', { command, shell })
    if (denied) assert.match(reason, refusal)
    else assert.equal(reason, undefined)
  })
  for (const command of [
    'cat x > src/y', 'cat <<EOF >>src/y\nhello\nEOF', 'echo hi | tee src/y',
    'sed -i s/a/b/ src/y', 'perl -pi -e "s/a/b/" src/y', 'cp x src/y', 'mv x src/y',
    'rm -f x', 'touch x', 'mkdir src', 'del file', 'cmd /c del file', 'bash -c "rm file"', 'echo a | Out-File src/y',
    'Set-Content -LiteralPath src/y -Value hello', 'scbOther | ac src/y',
    '[IO.File]::WriteAllText("x","hi")', 'node -e "require(\'fs\').writeFileSync(\'x\',\'y\')"',
    'python -c "open(\'x\',\'w\').write(\'hi\')"', 'npx prettier --write .', 'eslint --fix file',
    'npm install', 'pnpm add dep', 'yarn install', 'git -c user.name=x commit -m hi',
    ...'add commit apply am checkout switch restore reset merge rebase cherry-pick revert stash pull rm mv'.split(' ').map(v => 'git ' + v),
  ]) assert.match(await bash(command), refusal, command)
  for (const command of [
    'git diff', 'git status', 'git fetch origin', 'git log', 'git push origin HEAD',
    'gh pr view 3', 'git worktree add ../tree origin/main', 'git worktree list', 'node --test',
    'npm test', 'sed -n 1p x', 'rg "git add" .', 'git diff > .audit/poteto/id/evidence/x',
    'cat x > ../scratch', 'cp x ../copy', 'echo hi | Out-File -FilePath ../copy',
    'git status 2>&1', 'cat x > /dev/null', 'prettier --check .', 'rg -w pattern',
  ]) assert.equal(await bash(command), undefined, command)
  assert.equal(await bash('mkdir scratch', bare), undefined)
  assert.match(await check('claude', 'PowerShell', { command: 'Set-Content -Encoding utf8 worktrees/feature/a.js x' }, bare), refusal)
  assert.match(await check('antigravity', 'run_command', { CommandLine: 'rm file' }, null), refusal)
  assert.match(await bash('echo text >> .git/config'), refusal)
  assert.match(await bash('cd worktrees/feature && touch x', bare), refusal)
  assert.match(await bash('git -C worktrees/feature add x', bare), refusal)
  assert.match(await bash('Set-Location "worktrees/feature"; ni x', bare), refusal)
  assert.match(await bash('echo x > link/file', notes), refusal)
  assert.match(await check('claude', 'Write', { file_path: 'file' }, repo, { agent_id: 'nested' }), refusal)
  assert.match(await check('claude', 'PowerShell', { command: 'ri src' }), refusal)
  assert.match(await check('codex', 'exec_command', { cmd: 'rm x', workdir: tree }, bare), refusal)
  assert.match(await check('codex', 'apply_patch', { input: '*** Update File: ../outside\n*** Move to: x' }), refusal)
  assert.match(await check('codex', 'exec', { code: 'await tools.exec_command({cmd:"ls"}); await tools.exec_command({cmd:"git add ."})' }), refusal)
  assert.equal(await check('codex', 'exec', { code: 'await tools.exec_command({cmd:\'rg "a \\\\" > b" src\', shell:"bash"})' }), undefined)
  assert.match(await check('codex', 'exec', 'await tools.apply_patch("*** Add File: x\\n+hi")'), refusal)
  for (const name of ['edit_file', 'write_file', 'multi_replace_file_content', 'replace_file_content', 'write_to_file'])
    assert.match(await check('antigravity', name, { TargetFile: join(tree, 'file') }, bare), refusal)
  assert.match(await check('antigravity', 'run_command', { CommandLine: 'rm file', Cwd: tree }, bare,
    { rootConversationId: 'parent', conversationId: 'nested' }), refusal)
  assert.equal(await check('antigravity', 'read_file', { Path: join(tree, 'file') }), undefined)
  assert.equal(await check('claude', 'Write', { file_path: join(notes, 'plan.md') }), undefined)
  process.env.T3CODE_THREAD_ID = 'ordinary'
  assert.equal(await bash('git add .'), undefined)
})

test('only Bash maps Git Bash drive paths on Windows', { skip: process.platform !== 'win32' }, () => {
  for (const [tool, command, target] of [
    ['Bash', 'echo x > /c/repo/wt/a.js', 'C:/repo/wt/a.js'],
    ['Bash', 'cd /c/repo/wt && sed -i s/a/b/ a.js', 'C:/repo/wt/a.js'],
    ['PowerShell', 'echo x > /c/repo/wt/a.js', 'C:/c/repo/wt/a.js'],
    ['Bash', 'cmd /c "echo x > /c/repo/wt/a.js"', 'C:/c/repo/wt/a.js'],
  ]) assert.deepEqual(writes(tool, {}, command, 'C:/repo'), [resolve(target)], command)
})
