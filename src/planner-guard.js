import {
  PLANNER_READ_ONLY_CODE,
  PLANNER_READ_ONLY_ERROR_NAME,
  TOOL_HANDOFF,
  TOOL_REPLAN,
} from './routes.js'
import { isOrchestratorActive, lastRoleOf, nextRoleOf } from './projection.js'

const BLOCKED_TOOL_NAMES = new Set([
  // Workspace file mutations
  'write',
  'edit',
  'apply_patch',
  'write_file',
  'edit_file',
  'create_file',
  'delete_file',
  'replace_file_content',
  'multi_replace_file_content',
  'notebook_edit',
  // Terminal mutations
  'terminal_open',
  'terminal_send',
  'terminal_signal',
  'terminal_close',
  // Other mutating DSH built-in tools
  'document_convert',
  'schedule_create',
  'schedule_edit',
  'team_task_update',
  'job_kill',
  'subagent',
  'subagent_fork',
  'workflow',
  'ralph',
  'session_send_message',
  'team_task_create',
  'send_message',
  'interrupt_agent',
  // A top-level PTC program can use Node's fs/subprocess APIs directly, so
  // allowing the run_code envelope would bypass every tool-level check.
  'run_code',
])

const SHELL_TOOL_NAMES = new Set(['bash', 'pwsh', 'shell', 'run_command'])

// Planner is default-deny: only explicitly audited, model-facing read-only
// tools may run while the guard is active. Any MCP/custom/unknown tool is
// rejected rather than trusted because it is absent from a mutation denylist.
const READ_ONLY_TOOL_NAMES = new Set([
  'read', 'read_image', 'glob', 'grep',
  'web_search', 'web_fetch',
  'ask_user_question',
  'skill',
  'cordis_inspect',
  'get_goal',
  'list_agents', 'list_subagent_models', 'list_host',
  'load_workspace_dependencies',
  'document_render',
  'terminal_read', 'terminal_list',
  'schedule_list', 'schedule_view',
  'job_list', 'job_output',
  'team_task_list', 'team_task_get',
  'session_search', 'session_event_search', 'session_event_trace', 'session_event_read', 'session_trace',
])

const READ_ONLY_UTILITIES = new Set([
  'ls', 'll', 'la', 'dir', 'pwd', 'cat', 'head', 'tail', 'wc',
  'stat', 'readlink', 'realpath', 'dirname', 'basename',
  'which', 'whereis', 'type', 'echo', 'printf',
  'true', 'false', 'test',
  'grep', 'egrep', 'fgrep', 'rg',
  'diff', 'cmp', 'comm', 'sort', 'uniq', 'cut', 'tr', 'nl',
  'od', 'hexdump', 'jq',
  'uname', 'whoami', 'id', 'printenv',
  'ps', 'df', 'du', 'free', 'nproc', 'lscpu',
  'sha256sum', 'md5sum', 'shasum', 'cksum', 'strings',
])

const READ_ONLY_POWERSHELL_CMDLETS = new Set([
  'get-childitem', 'gci',
  'get-content', 'gc',
  'get-item', 'gi',
  'get-itemproperty',
  'get-location', 'gl',
  'select-string', 'sls',
  'select-object', 'select',
  'where-object',
  'measure-object', 'measure',
  'format-table', 'ft',
  'format-list', 'fl',
  'out-string',
  'write-host',
  'test-path',
  'resolve-path',
  'get-command', 'gcm',
  'get-process', 'gps',
  'get-date',
  'get-filehash',
  'compare-object',
  'get-help',
])

const FORBIDDEN_COMMAND_NAMES = new Set([
  'out-file', 'set-content', 'add-content', 'tee-object', 'tee',
  'new-item', 'remove-item', 'move-item', 'copy-item', 'rename-item',
  'clear-content', 'set-item', 'eval', 'exec', 'xargs',
])

const FIND_MUTATION_FLAGS = new Set([
  '-delete', '-exec', '-execdir', '-ok', '-okdir',
  '-fprint', '-fprint0', '-fprintf', '-fls',
])

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree',
  'grep', 'blame', 'describe', 'shortlog', 'merge-base',
  'cat-file', 'for-each-ref', 'name-rev', 'check-ignore', 'rev-list',
  'count-objects',
])

const GIT_BRANCH_MUTATION_FLAGS = new Set([
  '-d', '-D', '-m', '-M', '-c', '-C', '-f',
  '--delete', '--move', '--copy', '--force',
  '--set-upstream-to', '-u', '--unset-upstream', '--edit-description',
])

const GIT_BRANCH_LIST_FLAGS = new Set([
  '-a', '--all', '-r', '--remotes', '-v', '-vv', '-l', '--list',
  '--show-current', '--contains', '--no-contains', '--merged', '--no-merged',
  '--points-at', '--sort', '--format', '--color', '--no-color',
  '--column', '--no-column', '--abbrev', '--no-abbrev',
])

const GIT_CONFIG_READ_FLAGS = new Set([
  '--get', '--get-all', '--get-regexp', '--list', '-l',
])

const GIT_CONFIG_SCOPE_FLAGS = new Set([
  '--global', '--system', '--local', '--worktree', '--includes', '--no-includes',
])

const TOOLCHAIN_BINARIES = new Set([
  'node', 'npm', 'pnpm', 'yarn', 'npx',
  'python', 'python3', 'py', 'pip', 'pip3',
  'cargo', 'rustc', 'go', 'java', 'javac', 'dotnet',
  'tsc', 'docker', 'kubectl', 'gh',
])

const VERSION_OR_HELP_ARGS = new Set([
  '--version', '-v', '-V', '--help', '-h', 'version',
])

const NODE_PKG_MANAGERS = new Set(['npm', 'pnpm', 'yarn'])
const NODE_PKG_READ_SUBCOMMANDS = new Set(['ls', 'list', 'view', 'info', 'outdated', 'why'])
const CARGO_READ_SUBCOMMANDS = new Set(['metadata', 'tree'])
const GO_READ_SUBCOMMANDS = new Set(['version', 'env', 'list'])
const GH_RESOURCE_NOUNS = new Set(['pr', 'issue', 'repo', 'release'])
const GH_READ_VERBS = new Set(['view', 'list', 'status', 'diff', 'checks'])

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

/**
 * Returns true whenever Planner read-only enforcement applies:
 * active orchestration, and NOT a genuine Executor step (lastUsed=executor, next=executor).
 * This covers normal Planner steps, same-step trailing calls after handoff,
 * and same-step trailing calls after replan / review / friction switches.
 */
export function isPlannerGuardedStep(state) {
  return isOrchestratorActive(state)
    && !(lastRoleOf(state) === 'executor' && nextRoleOf(state) === 'executor')
}

/**
 * Quote-aware scan that rejects unsafe shell constructs (command substitution,
 * process substitution, output redirection, backgrounding, unclosed quotes)
 * and splits the command string into raw top-level segments on &&, ||, ;, |.
 */
function splitShellSegments(command) {
  const segments = []
  let current = ''
  let quote = null // null | "'" | '"'

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    const next = command[i + 1]

    if (quote === "'") {
      current += ch
      if (ch === "'") quote = null
      continue
    }

    if (quote === '"') {
      if (ch === '\\' && i + 1 < command.length) {
        current += ch + next
        i += 1
        continue
      }
      if (ch === '`' || (ch === '$' && next === '(')) return null
      current += ch
      if (ch === '"') quote = null
      continue
    }

    // Outside quotes
    if (ch === '\\' && i + 1 < command.length) {
      current += ch + next
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }

    // No subshells, PowerShell subexpressions/script blocks/type casts, or
    // bash brace groups in an allowed command. All of these can execute an
    // arbitrary command even when the leading executable is read-only (for
    // example `Where-Object { Remove-Item x }` or `Get-Content (Remove-Item x)`).
    if (ch === '`' || (ch === '$' && next === '(')) return null
    if ((ch === '<' || ch === '>') && next === '(') return null
    if ('(){}[]'.includes(ch)) return null

    // Output redirections: >, >>, >|, &>, 1>, 2>, etc.
    if (ch === '>') return null
    if (ch === '&' && next === '>') return null

    if (ch === '&' && next === '&') {
      segments.push(current)
      current = ''
      i += 1
      continue
    }
    if (ch === '|' && next === '|') {
      segments.push(current)
      current = ''
      i += 1
      continue
    }
    if (ch === '&') return null // background execution
    if (ch === ';' || ch === '|') {
      segments.push(current)
      current = ''
      continue
    }

    current += ch
  }

  if (quote !== null) return null
  segments.push(current)
  return segments
}

function tokenizeSegment(segment) {
  const tokens = []
  let current = ''
  let hasToken = false
  let quote = null

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]

    if (quote === "'") {
      if (ch === "'") quote = null
      else current += ch
      continue
    }

    if (quote === '"') {
      if (ch === '\\' && i + 1 < segment.length) {
        current += segment[i + 1]
        i += 1
        continue
      }
      if (ch === '"') quote = null
      else current += ch
      continue
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }

    hasToken = true
    if (ch === '\\' && i + 1 < segment.length) {
      current += segment[i + 1]
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    current += ch
  }

  if (quote !== null) return null
  if (hasToken) tokens.push(current)
  return tokens
}

function normalizeBinaryName(token) {
  let name = token.toLowerCase()
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
  if (slash >= 0) name = name.slice(slash + 1)
  if (name.endsWith('.exe')) name = name.slice(0, -4)
  return name
}

function isReadOnlyFind(args) {
  for (const arg of args) {
    if (FIND_MUTATION_FLAGS.has(arg.toLowerCase())) return false
  }
  return true
}

function isReadOnlySort(args) {
  for (const arg of args) {
    const lower = arg.toLowerCase()
    if (lower === '-o' || lower === '--output' || lower.startsWith('--output=')) return false
    if (lower.startsWith('--compress-program')) return false
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.includes('o')) {
      return false
    }
  }
  return true
}

function isReadOnlyRg(args) {
  for (const arg of args) {
    const lower = arg.toLowerCase()
    if (lower === '--pre' || lower.startsWith('--pre=')) return false
    if (lower === '--pre-glob' || lower.startsWith('--pre-glob=')) return false
  }
  return true
}

function isReadOnlyUniq(args) {
  // `uniq [OPTION]... [INPUT [OUTPUT]]`: a second positional operand is an
  // output file, so only permit one input operand.
  let operands = 0
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (
      arg === '-f' || arg === '-s' || arg === '-w'
      || arg === '--skip-fields' || arg === '--skip-chars' || arg === '--check-chars'
    ) {
      i += 1
      continue
    }
    if (arg.startsWith('-')) continue
    operands += 1
    if (operands > 1) return false
  }
  return true
}

function hasGitOutputOrExecOption(args) {
  for (const arg of args) {
    const lower = arg.toLowerCase()
    if (lower.startsWith('--output')) return true
    if (lower.startsWith('--open-files-in-pager')) return true
    if (lower === '--ext-diff' || lower === '--textconv') return true
  }
  return false
}

function isReadOnlyGitConfig(rest) {
  let i = 0
  while (i < rest.length) {
    const token = rest[i]
    if (GIT_CONFIG_SCOPE_FLAGS.has(token)) {
      i += 1
      continue
    }
    if (token === '--file' || token === '-f') {
      i += 2
      continue
    }
    if (token.startsWith('--file=')) {
      i += 1
      continue
    }
    break
  }
  const flag = rest[i]
  if (!GIT_CONFIG_READ_FLAGS.has(flag)) return false
  const operands = rest.slice(i + 1)
  if (flag === '--list' || flag === '-l') return operands.length === 0
  if (operands.length < 1 || operands.length > 2) return false
  return operands.every(token => !token.startsWith('-'))
}

function isReadOnlyGitRemote(rest) {
  if (rest.length === 0) return true
  if (rest[0] === '-v' || rest[0] === '--verbose') return rest.length === 1

  const sub = rest[0]
  const args = rest.slice(1)
  if (sub === 'show') {
    const operands = args.filter(token => !token.startsWith('-'))
    return operands.length === 1 && args.every(token => token === '-n' || !token.startsWith('-'))
  }
  if (sub === 'get-url') {
    const operands = args.filter(token => !token.startsWith('-'))
    return operands.length === 1
      && args.every(token => token === '--push' || token === '--all' || !token.startsWith('-'))
  }
  return false
}

function isReadOnlyGit(args) {
  let i = 0
  while (i < args.length) {
    const arg = args[i]
    if (arg === '-C' || arg === '--git-dir' || arg === '--work-tree') {
      i += 2
      continue
    }
    if (
      arg.startsWith('--git-dir=')
      || arg.startsWith('--work-tree=')
      || arg === '--no-pager'
      || arg === '-P'
      || arg === '--literal-pathspecs'
    ) {
      i += 1
      continue
    }
    break
  }

  const sub = args[i]
  if (!sub) return false
  const rest = args.slice(i + 1)

  if (VERSION_OR_HELP_ARGS.has(sub)) return true
  if (GIT_READ_ONLY_SUBCOMMANDS.has(sub)) return !hasGitOutputOrExecOption(rest)

  if (sub === 'branch') {
    let listing = false
    for (let j = 0; j < rest.length; j += 1) {
      const token = rest[j]
      if (GIT_BRANCH_MUTATION_FLAGS.has(token)) return false
      if (token.startsWith('--set-upstream-to=')) return false
      if (token === '-l' || token === '--list') {
        listing = true
        continue
      }
      if (token.startsWith('-')) {
        const flagName = token.includes('=') ? token.slice(0, token.indexOf('=')) : token
        if (!GIT_BRANCH_LIST_FLAGS.has(flagName)) return false
        if (
          !token.includes('=')
          && (flagName === '--contains'
            || flagName === '--no-contains'
            || flagName === '--merged'
            || flagName === '--no-merged'
            || flagName === '--points-at'
            || flagName === '--sort'
            || flagName === '--format')
        ) {
          j += 1
        }
        continue
      }
      // Positional arg is only safe when --list / -l was explicitly requested.
      if (!listing) return false
    }
    return true
  }

  if (sub === 'tag') {
    if (rest.length === 0) return true
    const allowedTagFlags = new Set(['-l', '--list', '-n', '-v', '--verify'])
    return allowedTagFlags.has(rest[0])
      && rest.every(token => token !== '-d' && token !== '--delete' && token !== '-a' && token !== '-s' && token !== '-f')
  }

  if (sub === 'remote') {
    return isReadOnlyGitRemote(rest)
  }

  if (sub === 'config') {
    return isReadOnlyGitConfig(rest)
  }

  return false
}

function isReadOnlyToolchain(cmd, args) {
  if (args.length === 1 && VERSION_OR_HELP_ARGS.has(args[0])) return true
  if (NODE_PKG_MANAGERS.has(cmd) && args.length >= 1 && NODE_PKG_READ_SUBCOMMANDS.has(args[0])) {
    return true
  }
  if (cmd === 'cargo' && args.length >= 1 && CARGO_READ_SUBCOMMANDS.has(args[0])) {
    return true
  }
  if (cmd === 'go' && args.length >= 1 && GO_READ_SUBCOMMANDS.has(args[0])) {
    if (args[0] === 'env') {
      // `go env -w` / `-u` mutate the persistent Go environment; the read
      // forms (`go env`, `go env NAME`, `-json`, `-changed`) stay allowed.
      return !args.slice(1).some(arg => arg === '-w' || arg === '-u')
    }
    return true
  }
  if (cmd === 'gh') {
    if (args[0] === 'auth' && args[1] === 'status') return true
    if (args.length >= 2 && GH_RESOURCE_NOUNS.has(args[0]) && GH_READ_VERBS.has(args[1])) {
      return true
    }
  }
  return false
}

function isReadOnlySegment(segment) {
  const tokens = tokenizeSegment(segment)
  if (tokens === null || tokens.length === 0) return false

  let start = 0
  // Strip leading FOO=bar environment assignments when followed by a command.
  while (start < tokens.length - 1 && ENV_ASSIGNMENT_RE.test(tokens[start])) {
    start += 1
  }
  while (start < tokens.length) {
    const head = normalizeBinaryName(tokens[start])
    if (head === 'command' && start < tokens.length - 1) {
      start += 1
      continue
    }
    break
  }

  const argv = tokens.slice(start)
  if (argv.length === 0) return false

  // Reject dangerous PowerShell / shell write tokens anywhere in the segment command position
  const cmd = normalizeBinaryName(argv[0])
  const args = argv.slice(1)

  if (FORBIDDEN_COMMAND_NAMES.has(cmd)) return false
  if (READ_ONLY_POWERSHELL_CMDLETS.has(cmd)) return true
  if (cmd === 'find') return isReadOnlyFind(args)
  if (cmd === 'sort') return isReadOnlySort(args)
  if (cmd === 'rg') return isReadOnlyRg(args)
  if (cmd === 'uniq') return isReadOnlyUniq(args)
  if (READ_ONLY_UTILITIES.has(cmd)) return true
  if (cmd === 'git') return isReadOnlyGit(args)
  if (TOOLCHAIN_BINARIES.has(cmd)) return isReadOnlyToolchain(cmd, args)
  return false
}

/**
 * Conservative allowlist check for shell commands executed while Planner is active.
 */
export function isReadOnlyShellCommand(command) {
  if (typeof command !== 'string') return false
  const trimmed = command.trim()
  if (!trimmed) return false
  if (/[\r\n]/.test(trimmed)) return false

  const segments = splitShellSegments(trimmed)
  if (segments === null || segments.length === 0) return false

  for (const segment of segments) {
    if (!segment.trim()) return false
    if (!isReadOnlySegment(segment)) return false
  }
  return true
}

function makeDenial(toolName, detail, options = {}) {
  const budgetExhausted = options.budgetExhausted === true
  const shellHint = options.shell === true
    ? ' Use read/glob/grep for file inspection; the conservative shell allowlist does not support variable assignments, script blocks, subexpressions, or redirection.'
    : ''
  const actionHint = budgetExhausted
    ? `This turn's handoff budget is exhausted, so do not call ${TOOL_HANDOFF}. Finish by reporting what is done and what remains to the user; if a persistent DSH goal tool is available, Planner may call create_goal to continue in a new goal round.`
    : `You are in the Planner step; finish read-only inspection and call ${TOOL_HANDOFF} with an executable plan for Executor.`
  const suffix = detail ? ` (${detail})` : ''
  return {
    reason:
      `Planner read-only guard blocked "${toolName}"${suffix}. ${actionHint}${shellHint}`,
    info: {
      name: PLANNER_READ_ONLY_ERROR_NAME,
      code: PLANNER_READ_ONLY_CODE,
    },
  }
}

/**
 * Evaluate whether a tool call is permitted during a guarded Planner step.
 * Returns null if allowed, or { reason, info } if denied.
 */
export function evaluatePlannerToolAccess(exec, allowedTools = [], context = {}) {
  const name = String(exec?.name ?? '')
  if (!name) return null
  if (name === TOOL_HANDOFF || name === TOOL_REPLAN) return null
  const budgetExhausted = context.budgetExhausted === true

  // Goal management does not change the workspace, and DSH itself enforces
  // whether the current turn may create or edit a goal. Allow it so a Planner
  // that has used its handoff budget can persist unfinished work instead of
  // promising a next turn that will never start by itself.
  if (name === 'update_goal') return null
  if (name === 'create_goal') {
    if (budgetExhausted) return null
    return makeDenial(name, 'only available to Planner when the handoff budget is exhausted')
  }

  if (BLOCKED_TOOL_NAMES.has(name)) {
    return makeDenial(name, 'workspace or state mutation', { budgetExhausted })
  }

  if (name === 'str_replace_editor') {
    const command = exec?.arguments?.command
    if (command === 'view') return null
    return makeDenial(name, `command "${String(command ?? '')}" is not read-only`, { budgetExhausted })
  }

  if (SHELL_TOOL_NAMES.has(name)) {
    const cmd = exec?.arguments?.command ?? exec?.arguments?.cmd ?? exec?.arguments?.CommandLine
    if (isReadOnlyShellCommand(cmd)) return null
    return makeDenial(name, 'command is not in the read-only allowlist', { budgetExhausted, shell: true })
  }

  if (READ_ONLY_TOOL_NAMES.has(name)) return null
  if (Array.isArray(allowedTools) && allowedTools.includes(name)) return null
  return makeDenial(name, 'tool is not in the Planner read-only allowlist', { budgetExhausted })
}
