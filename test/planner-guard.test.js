import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluatePlannerToolAccess, isReadOnlyShellCommand } from '../src/planner-guard.js'
import {
  PLANNER_READ_ONLY_CODE,
  PLANNER_READ_ONLY_ERROR_NAME,
  TOOL_HANDOFF,
  TOOL_REPLAN,
} from '../src/routes.js'

test('isReadOnlyShellCommand allows safe inspection commands', () => {
  const allowed = [
    'git status',
    'git diff',
    'git log -n 5',
    'git branch -a',
    'git show HEAD',
    'git -C src status',
    'git tag -l',
    'git remote -v',
    'git remote show origin',
    'git config --get user.name',
    'ls -la',
    'rg "foo|bar" src/',
    'grep "a > b" file.txt',
    'cat src/plugin.js | head -n 20',
    'Get-ChildItem src',
    "Write-Host 'ready'",
    'Select-String -Path src\\*.js -Pattern "handoff"',
    'node --version',
    'npm ls',
    'pnpm view zod version',
    'cargo tree',
    'go version',
    'gh pr list',
    'gh auth status',
    'find src -name "*.js"',
    'FOO=1 rg bar src',
    'go env GOTOOLCHAIN',
    'git config --global --get user.name',
    'git log --oneline -n 5',
    'pwd && git status',
    'sort input.txt | uniq',
    'uniq input.txt',
  ]
  for (const command of allowed) {
    assert.equal(isReadOnlyShellCommand(command), true, `expected read-only: ${command}`)
  }
})

test('isReadOnlyShellCommand blocks mutating, deceptive, and unparseable commands', () => {
  const blocked = [
    '',
    '   ',
    'rm -rf tmp',
    'echo hi > x.txt',
    'cat a >> b',
    'sed -i \'s/a/b/\' f',
    'awk \'{ print $1 > "out" }\' f',
    'python -c "open(\'x\',\'w\')"',
    'node -e "fs.writeFileSync(\'x\', \'y\')"',
    'git commit -m x',
    'git checkout -b x',
    'git branch new-branch',
    'git branch -D old',
    'git reset --hard',
    'git tag v1.0',
    'git config user.name foo',
    'npm install',
    'npm test',
    'Set-Content x.txt hi',
    'Out-File x.txt',
    'ls $(whoami)',
    'ls `pwd`',
    'find . -delete',
    'find . -exec rm {} ;',
    'sort -o out.txt in.txt',
    'cat a\nrm -rf /',
    'ls "unclosed',
    'ls &',
    'ls | ',
    'xargs rm',
    // Argument-level escapes from the first review that must stay closed.
    'env -i rm -rf tmp',
    'env -S "rm -rf tmp"',
    'rg --pre rm foo .',
    'rg --pre-glob "*" --pre sh foo .',
    'git diff --output=x.txt',
    'git log --output=x.txt',
    'git show --output=x.txt HEAD',
    'git grep --open-files-in-pager=rm foo',
    'git reflog expire --all',
    'git remote -v set-url origin https://example.invalid/x.git',
    'go env -w GOTOOLCHAIN=local',
    'sort --compress-program=sh in.txt',
    'Where-Object { Remove-Item x }',
    'Get-Content (Remove-Item x)',
    "Get-ChildItem [scriptblock]'Remove-Item x'",
    'uniq in.txt out.txt',
    'git config user.name foo --get',
  ]
  for (const command of blocked) {
    assert.equal(isReadOnlyShellCommand(command), false, `expected blocked: ${command}`)
  }
})

test('evaluatePlannerToolAccess guards mutations while allowing read-only and control tools', () => {
  assert.equal(evaluatePlannerToolAccess({ name: TOOL_HANDOFF, arguments: { plan: 'p' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: TOOL_REPLAN, arguments: { reason: 'r', summary: 's' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: 'read', arguments: { path: 'a.js' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: 'grep', arguments: { pattern: 'x' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: 'str_replace_editor', arguments: { command: 'view', path: 'a.js' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: 'bash', arguments: { command: 'git status' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: 'pwsh', arguments: { command: 'Get-ChildItem src' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: 'web_search', arguments: { query: 'x' } }), null)
  assert.equal(evaluatePlannerToolAccess({ name: 'ask_user_question', arguments: {} }), null)
  for (const name of ['terminal_read', 'terminal_list', 'document_render', 'list_host']) {
    assert.equal(evaluatePlannerToolAccess({ name, arguments: {} }), null, `expected ${name} allowed`)
  }

  // A top-level PTC program can use Node's fs API directly, so run_code is
  // denied for Planner. Nested ordinary tool calls are still guarded by name.
  const nestedRunCode = evaluatePlannerToolAccess({
    name: 'run_code',
    parent: Symbol('p'),
    arguments: { code: 'return 1' },
  })
  assert.equal(nestedRunCode?.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(evaluatePlannerToolAccess({ name: 'read', parent: Symbol('p'), arguments: { path: 'a.js' } }), null)
  const nestedWrite = evaluatePlannerToolAccess({ name: 'write', parent: Symbol('p'), arguments: { path: 'a.js' } })
  assert.equal(nestedWrite?.info?.code, PLANNER_READ_ONLY_CODE)
  assert.equal(nestedWrite?.info?.name, PLANNER_READ_ONLY_ERROR_NAME)
  assert.match(nestedWrite.reason, /orchestrator_handoff/)

  for (const name of [
    'write', 'edit', 'apply_patch', 'terminal_send', 'document_convert',
    'subagent', 'workflow', 'schedule_edit', 'create_goal', 'job_kill',
    'some_unknown_mcp_tool',
  ]) {
    const denial = evaluatePlannerToolAccess({ name, arguments: {} })
    assert.equal(denial?.info?.code, PLANNER_READ_ONLY_CODE, `expected ${name} blocked`)
  }
  for (const command of ['create', 'str_replace', 'insert', undefined]) {
    const denial = evaluatePlannerToolAccess({ name: 'str_replace_editor', arguments: { command } })
    assert.equal(denial?.info?.code, PLANNER_READ_ONLY_CODE, `expected str_replace_editor(${command}) blocked`)
  }
  assert.equal(
    evaluatePlannerToolAccess({ name: 'bash', arguments: { command: 'npm test' } })?.info?.code,
    PLANNER_READ_ONLY_CODE,
  )

  // Extra third-party/MCP read-only tools are opt-in by exact name. They do
  // not override DSH's blocked names or the shell argument checks.
  assert.equal(
    evaluatePlannerToolAccess({ name: 'mnemon_document_search', arguments: {} })?.info?.code,
    PLANNER_READ_ONLY_CODE,
  )
  assert.equal(
    evaluatePlannerToolAccess(
      { name: 'mnemon_document_search', arguments: {} },
      ['mnemon_document_search'],
    ),
    null,
  )
  assert.equal(
    evaluatePlannerToolAccess({ name: 'write', arguments: {} }, ['write'])?.info?.code,
    PLANNER_READ_ONLY_CODE,
  )
  assert.equal(
    evaluatePlannerToolAccess(
      { name: 'bash', arguments: { command: 'npm test' } },
      ['bash'],
    )?.info?.code,
    PLANNER_READ_ONLY_CODE,
  )
})
