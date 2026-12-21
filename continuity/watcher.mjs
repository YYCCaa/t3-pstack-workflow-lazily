import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = 'skills/poteto-mode/scripts/watch-pr/'
const originals = {
  'types.ts': '25cf7534be553ab7d3098e5de1002f96b04a985cf43e794baa91725c5b166049',
  'github.ts': '839c0384ec65a1504fe50feaaa8d568d032206ee145a2e3e6f0d1a03cfb3a201',
  'policy.ts': '5936167e11b3a3964e5f65ad61a04ec7b729aeeb9fabe8d98b5ea8d3ea2ad17c',
  'cli.ts': '75d3deb9828ee91828ce4a0783f0ea911b02c262a4230c30125798ab2eec581c',
  'render.ts': 'e0c62f5b1f487d338cc8548a171218eb35b9341fc69e9bba42c7b7c0a6db7ff1',
  'fakes.test-helper.ts': '97e20157614fb5f3596156e7ebe86742e02b1be7938a7837c5dd6eab703109fb',
}
export const watcherFiles = Object.keys(originals).map((file) => root + file)

export function prepareWatcher(dir) {
  const staged = new Map()
  for (const [file, hash] of Object.entries(originals)) {
    const path = join(dir, root, file)
    let source = readFileSync(path, 'utf8')
    assert.equal(
      createHash('sha256').update(source).digest('hex'),
      hash,
      `Expected pstack 3.1.2 ${file}`,
    )
    const locate = (text) => {
      const index = source.indexOf(text)
      assert(index >= 0 && index === source.lastIndexOf(text), `${file}: expected one ${text}`)
      return index
    }
    function replace(before, after, until) {
      const start = locate(before)
      const end = until ? locate(until) : start + before.length
      assert(end > start)
      source = source.slice(0, start) + after + source.slice(end)
    }
    patches[file](replace)
    staged.set(path, source)
  }
  for (const [path, source] of staged) writeFileSync(path, source)
}

const patches = {
  'types.ts'(edit) {
    edit(
      '  readonly isDraft: boolean;',
      `  readonly isDraft: boolean;
  readonly mergeCommitOid?: string | null;`,
    )
    edit(
      '  readonly proof: {',
      `  readonly proof: {
    readonly headRefOid?: string;`,
    )
    edit(
      'export interface MergedPr {',
      `export interface MergedPr {
  readonly baseRefName: string;
  readonly mergeCommitOid: string | null;`,
    )
    edit(
      '  | "closed-without-merge"',
      `  | "unexpected-base"
  | "unverified-merge"
  | "closed-without-merge"`,
    )
    edit(
      'export interface PollingOptions {',
      `export interface PollingOptions {
  readonly expectedBase?: string;`,
    )
    edit('export type RollupPage =', `export type RollupPage = { readonly oid?: string } & (`)
    edit('  | { readonly kind: "no-rollup" };', '  | { readonly kind: "no-rollup" });')
  },

  'cli.ts'(edit) {
    edit(
      '  readonly queuedStack: boolean;',
      `  readonly queuedStack: boolean;
  readonly expectedBase?: string;`,
    )
    edit(
      '    .option("--interval <seconds>"',
      `    .option("--expected-base <branch>", "required merge target for --queued-stack")
    .option("--interval <seconds>"`,
    )
    edit(
      '  if (raw.stackPrs !== undefined',
      `  if (raw.queuedStack && (!raw.expectedBase?.trim() || raw.expectedBase.startsWith("-") || /\\s/.test(raw.expectedBase)))
    program.error("error: --queued-stack requires --expected-base <branch>");
  if (!raw.queuedStack && raw.expectedBase !== undefined)
    program.error("error: --expected-base requires --queued-stack");
  if (raw.stackPrs !== undefined`,
    )
    edit(
      '      interval: raw.interval,',
      `      expectedBase: raw.expectedBase,
      interval: raw.interval,`,
    )
  },

  'github.ts'(edit) {
    edit('state,mergedAt,isDraft"', 'state,mergedAt,mergeCommit,isDraft"')
    edit(
      '    isDraft: object.isDraft,',
      `    isDraft: object.isDraft,
    mergeCommitOid: object.mergeCommit == null
      ? null
      : string(at(object.mergeCommit, ["oid"]), "pull request.mergeCommit.oid"),`,
    )
    edit('      commits(last: 1) {', '      headRefOid\\n      commits(last: 1) {')
    edit(
      '          commit {\\n            statusCheckRollup',
      '          commit {\\n            oid\\n            statusCheckRollup',
    )
    edit(
      '    if (commits.length === 0) return { checks: [], endCursor: null };',
      '    if (commits.length !== 1) throw new ChecksUnavailable("Missing PR head commit");',
    )
    edit(
      '    if (commit.statusCheckRollup === null) return { kind: "no-rollup" };',
      `    const oid = string(commit.oid, "commit.oid");
    if (!oid || oid !== at(value, ["data", "repository", "pullRequest", "headRefOid"]))
      throw new ChecksUnavailable("PR head changed while reading checks");
    if (commit.statusCheckRollup === null) return { oid, kind: "no-rollup" };`,
    )
    edit(
      '    return { checks, endCursor: page.hasNextPage && cursor ? cursor : null };',
      `    if (page.hasNextPage && (!cursor || cursor === after))
      throw new ChecksUnavailable("Incomplete check pagination");
    return { oid, checks, endCursor: page.hasNextPage ? cursor : null };`,
    )
    edit(
      'export async function resolveChecks(',
      `export async function resolveChecks(
  reader: T.GitHubReader,
  context: T.PrContext,
  head?: string
): Promise<T.CheckRead> {
  const expected = head ?? (await reader.pullRequest(context)).headRefOid;
  // gh pr checks has no commit ID. Use it only to corroborate a null rollup.
  const checks: T.Check[] = [];
  let after: string | null = null;
  do {
    const page = await reader.checkRollupPage(context, after);
    if (!expected || page.oid !== expected)
      throw new ChecksUnavailable("Check page does not match PR head " + expected);
    if ("kind" in page) {
      if (after === null && (await reader.checksFastPath(context)).kind === "none-reported")
        return { source: "none", checks: [] };
      throw new ChecksUnavailable("Cannot confirm absence of checks on " + expected);
    }
    checks.push(...page.checks);
    after = page.endCursor;
  } while (after !== null);
  const reported = nonEmpty(checks);
  if (!reported) throw new ChecksUnavailable("No readable checks on " + expected);
  return { source: "graphql-rollup", checks: reported };
}
`,
      'export async function resolveReviewThreads(',
    )
  },

  'fakes.test-helper.ts'(edit) {
    edit(
      '      return options.rollupPages?.[page++] ?? { checks: [], endCursor: null };',
      `      const fast = options.fastPath ?? { kind: "checks", checks: [passingCheck()] };
      return {
        oid: options.facts?.headRefOid ?? defaults.headRefOid!,
        ...(options.rollupPages?.[page++] ?? {
          checks: fast.kind === "checks" ? fast.checks : [],
          endCursor: null,
        }),
      };`,
    )
  },

  'policy.ts'(edit) {
    edit(
      'async function mergeAssessment(',
      `async function headHistory(reader: T.GitHubReader, facts: T.PullRequestFacts) {
  const commits = await reader.commitRollups(facts.context);
  const head = commits.at(-1);
  if (!head || !facts.headRefOid || head.oid !== facts.headRefOid)
    throw new ChecksUnavailable("Latest rollup does not match PR head " + facts.headRefOid);
  return { commits, head };
}
async function mergeAssessment(
  reader: T.GitHubReader,
  facts: T.PullRequestFacts
) {
  const { commits, head } = await headHistory(reader, facts);
  const headRollupState = head.state;
`,
      '  return {\n    hadPreviousPassingCi: commits.some(',
    )
    edit(
      '  const commits = await reader.commitRollups(facts.context);\n  if (commits.some(',
      '  const { commits } = await headHistory(reader, facts);\n  if (commits.some(',
    )
    edit('  if (facts.state === "MERGED" || facts.mergedAt !== null)', '  if (facts.state === "MERGED")')
    edit(
      '  const threads = await resolveReviewThreads(args.reader, args.context);',
      `  if (!facts.headRefOid?.trim() || facts.mergedAt !== null)
    throw new ChecksUnavailable("Missing head or inconsistent open PR state");
  const threads = await resolveReviewThreads(args.reader, args.context);`,
    )
    edit(
      'await resolveChecks(args.reader, args.context);',
      'await resolveChecks(args.reader, args.context, facts.headRefOid);',
    )
    edit(
      '    const base = {\n      source: checks.source,',
      `    if (!failed && !pending && merge.github.kind === "allowed" &&
        merge.github.headRollupState !== "SUCCESS")
      throw new ChecksUnavailable("Visible checks disagree with the current head rollup");
    const base = {
      source: checks.source,`,
    )
    edit(
      '  // A no-checks head may read BLOCKED',
      `  const settle = (await args.settler?.(facts)) ?? { kind: "off" };
  await confirmHead(args.reader, facts);
  // A no-checks head may read BLOCKED`,
    )
    edit('    settle: (await args.settler?.(facts)) ?? { kind: "off" },', '    settle,')
    edit(
      'const conflictBlocker =',
      `async function confirmHead(reader: T.GitHubReader, facts: T.PullRequestFacts) {
  const current = await reader.pullRequest(facts.context);
  if (current.headRefOid !== facts.headRefOid || current.baseRefName !== facts.baseRefName ||
      current.state !== "OPEN" || current.mergedAt !== null ||
      current.isDraft !== facts.isDraft || current.reviewDecision !== facts.reviewDecision ||
      current.mergeable !== facts.mergeable || current.mergeStateStatus !== facts.mergeStateStatus)
    throw new ChecksUnavailable("PR changed during status read for #" + facts.context.number);
}
const conflictBlocker =`,
    )
    edit(
      '    (row.ci.kind !== "ci-clean" && row.ci.kind !== "ci-none") ||',
      `    !row.facts.headRefOid ||
    (row.ci.kind !== "ci-clean" && row.ci.kind !== "ci-none") ||`,
    )
    edit(
      '    proof: {\n      mergeability:',
      `    proof: {
      headRefOid: row.facts.headRefOid,
      mergeability:`,
    )
    edit(
      '      result = await args.step();\n      failures = 0;',
      `      result = await args.step();
      // A partial sweep has not yet confirmed its earlier rows.
      if (result.kind !== "continue") failures = 0;`,
    )
    edit(
      '      mergedAt: row.facts.mergedAt,\n    };',
      `      mergedAt: row.facts.mergedAt,
      baseRefName: row.facts.baseRefName,
      mergeCommitOid: row.facts.mergeCommitOid ?? null,
    };`,
    )
    edit(
      '    if (args.statusOnly)\n      return {',
      `    // Earlier rows can change while the rest of a stack is being read.
    for (const row of complete.slice(0, -1))
      if (row.kind === "open") await confirmHead(args.dependencies.reader, row.facts);
    if (args.mode === "queued-stack") {
      const blocker = queueGate(complete, args.options.expectedBase);
      if (blocker) return { kind: "terminal", verdict: blockerVerdict(stamp, blocker) };
    }
    if (args.statusOnly)
      return {`,
    )
    edit(
      'export function evaluateQueue(',
      `function queueGate(rows: readonly T.PrSnapshot[], expectedBase?: string): T.MergeBlocker | null {
  for (const row of rows) {
    if (row.kind !== "merged") continue;
    const { state, baseRefName, mergedAt, mergeCommitOid } = row.facts;
    if (!expectedBase?.trim() || baseRefName !== expectedBase)
      return { kind: "merge-gate", pr: row.context, reason: "unexpected-base" };
    if (state !== "MERGED" || !mergedAt || !Number.isFinite(Date.parse(mergedAt)) ||
        !mergeCommitOid || !/^[a-f0-9]{40}$/i.test(mergeCommitOid) || /^0+$/.test(mergeCommitOid))
      return { kind: "merge-gate", pr: row.context, reason: "unverified-merge" };
  }
  return null;
}
export function evaluateQueue(`,
    )
    edit(
      '  const active = activeRows(state);',
      `  const blocker = queueGate(orderedRows(state), options.expectedBase);
  if (blocker) return { kind: "blocker", state, blocker };
  const active = activeRows(state);`,
    )
    edit(
      '                mergedAt: row.facts.mergedAt,',
      `                mergedAt: row.facts.mergedAt,
                baseRefName: row.facts.baseRefName,
                mergeCommitOid: row.facts.mergeCommitOid ?? null,`,
    )
    edit(
      '    if (merged === null) throw new Error("empty queue cannot complete");',
      '    if (!merged || merged.length !== state.queue.length) throw new Error("incomplete queue cannot complete");',
    )
    edit(
      '    const applied = applyQueueSnapshot(',
      `    const blocker = queueGate([snapshot], args.options.expectedBase);
    if (blocker) return { kind: "terminal", verdict: blockerVerdict(stamp, blocker) };
    const applied = applyQueueSnapshot(`,
    )
    edit(
      '    state = applied.state;',
      `    if (applied.completedSweepRows) {
      // Retry the sweep itself if an earlier head changed before publication.
      try {
        for (const row of applied.completedSweepRows)
          if (row.kind === "open" && row !== snapshot)
            await confirmHead(args.dependencies.reader, row.facts);
      } catch (error) {
        state = { ...state, work: null, nextSweepAt: 0 };
        throw error;
      }
    }
    state = applied.state;`,
    )
  },

  'render.ts'(edit) {
    edit(
      '        blocker.reason === "closed-without-merge"',
      `        blocker.reason === "unexpected-base"
          ? "verify the actual merge target against --expected-base"
          : blocker.reason === "unverified-merge"
          ? "verify the merge state, timestamp and merge commit OID"
          : blocker.reason === "closed-without-merge"`,
    )
  },
}
