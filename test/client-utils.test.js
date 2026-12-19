import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { en, zh } from '../src/client/locales.js'
import {
  buildModelLookup,
  cloneSelection,
  defaultEffortFor,
  filterModelGroups,
  roleLabel,
  selectionDisplay,
  selectionKey,
  selectionToken,
  statusOf,
} from '../src/client/model-utils.js'

const groups = [
  {
    id: 'alpha',
    name: 'Alpha Provider',
    models: [
      {
        id: 'alpha-one',
        name: 'Alpha One',
        description: 'General model',
        reasoning: {
          efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
          defaultEffort: 'high',
        },
      },
      { id: 'alpha-plain', name: 'Alpha Plain', description: 'No effort model' },
    ],
  },
  {
    id: 'beta',
    name: 'Beta',
    models: [{ id: 'beta-two', name: 'Beta Two' }],
  },
]

const lookup = buildModelLookup(groups)
const t = key => key

test('client model helpers build lookups and route tokens without guessing metadata', () => {
  assert.equal(lookup.size, 3)
  assert.equal(selectionKey({ provider: 'alpha', model: 'alpha-one' }), 'alpha\u0000alpha-one')
  assert.equal(selectionToken({ provider: 'alpha', model: 'alpha-one', reasoningEffort: 'high' }), 'alpha/alpha-one@high')
  assert.equal(selectionToken({ provider: 'alpha', model: 'alpha-one' }), 'alpha/alpha-one')
  assert.deepEqual(cloneSelection({ provider: 'alpha', model: 'alpha-one', reasoningEffort: 'high', extra: 1 }), {
    provider: 'alpha',
    model: 'alpha-one',
    reasoningEffort: 'high',
  })
  assert.equal(cloneSelection(null), null)
  assert.equal(defaultEffortFor(lookup, { provider: 'alpha', model: 'alpha-one' }), 'high')
  assert.equal(defaultEffortFor(lookup, { provider: 'alpha', model: 'alpha-plain' }), undefined)
})

test('client model labels use catalog names and effort captions, with graceful fallbacks', () => {
  assert.deepEqual(selectionDisplay({ provider: 'alpha', model: 'alpha-one', reasoningEffort: 'high' }, lookup, t), {
    name: 'Alpha One',
    meta: 'High',
    full: 'alpha/alpha-one@high',
  })
  assert.deepEqual(selectionDisplay({ provider: 'alpha', model: 'alpha-one' }, lookup, t), {
    name: 'Alpha One',
    meta: 'picker.defaultEffortShort',
    full: 'alpha/alpha-one',
  })
  assert.deepEqual(selectionDisplay({ provider: 'alpha', model: 'alpha-plain' }, lookup, t), {
    name: 'Alpha Plain',
    meta: 'picker.noEffortShort',
    full: 'alpha/alpha-plain',
  })
  assert.deepEqual(selectionDisplay({ provider: 'gone', model: 'missing' }, lookup, t), {
    name: 'missing',
    meta: 'gone',
    full: 'gone/missing',
  })
  assert.deepEqual(selectionDisplay(null, lookup, t), {
    name: 'choose',
    meta: null,
    full: 'choose',
  })
})

test('model groups filter by provider and model text and drop empty groups', () => {
  assert.deepEqual(filterModelGroups(groups, '').map(group => group.id), ['alpha', 'beta'])
  assert.deepEqual(filterModelGroups(groups, 'plain').map(group => group.id), ['alpha'])
  assert.deepEqual(filterModelGroups(groups, 'plain')[0].models.map(model => model.id), ['alpha-plain'])
  assert.deepEqual(filterModelGroups(groups, 'BETA').map(group => group.id), ['beta'])
  assert.deepEqual(filterModelGroups(groups, 'nothing-here'), [])
})

test('client status and role labels follow the projection view', () => {
  assert.deepEqual(statusOf({ enabled: false, halted: false, suspended: false }, t), { label: 'status.off', tone: 'off' })
  assert.deepEqual(statusOf({ enabled: true, halted: false, suspended: false }, t), { label: 'status.on', tone: 'on' })
  assert.deepEqual(statusOf({ enabled: true, halted: false, suspended: true }, t), { label: 'status.pausedManual', tone: 'warn' })
  assert.deepEqual(statusOf({ enabled: true, halted: true, suspended: false }, t), { label: 'status.pausedFailed', tone: 'warn' })
  assert.equal(roleLabel('planner', t), 'role.planner')
  assert.equal(roleLabel('executor', t), 'role.executor')
  assert.equal(roleLabel(null, t), 'role.none')
})

test('client dictionaries have identical key sets and all literal t() keys exist', async () => {
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(enKeys, zhKeys)
  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `zh.${key}`)
    assert.equal(typeof en[key], 'string', `en.${key}`)
    assert.ok(zh[key].length > 0 && en[key].length > 0, key)
  }

  const dir = fileURLToPath(new URL('../src/client/', import.meta.url))
  const names = (await readdir(dir)).filter(name => name.endsWith('.js') || name.endsWith('.jsx'))
  const found = new Set()
  for (const name of names) {
    const text = await readFile(join(dir, name), 'utf8')
    for (const match of text.matchAll(/\bt\(\s*['"]([^'"]+)['"]\s*\)/g)) found.add(match[1])
  }
  // Literal keys used through local result objects instead of direct t() calls.
  for (const key of ['role.planner', 'role.executor', 'role.none', 'status.off', 'status.on', 'status.pausedManual', 'status.pausedFailed']) {
    found.add(key)
  }
  const missing = [...found].filter(key => !Object.hasOwn(zh, key)).sort()
  assert.deepEqual(missing, [])
})
