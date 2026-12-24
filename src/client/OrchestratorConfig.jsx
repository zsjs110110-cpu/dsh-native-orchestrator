import { useEffect, useId, useRef, useState } from 'react'
import { h, Fragment } from './jsx.js'

const BOOLEAN_FIELDS = [
  ['autoReview', 'config.autoReview', 'config.autoReviewHint'],
  ['enforcePlannerReadOnly', 'config.guard', 'config.guardHint'],
  ['returnToPlannerOnUserMessage', 'config.returnOnUser', 'config.returnOnUserHint'],
]

const NUMBER_FIELDS = [
  ['maxHandoffsPerTurn', 1, 'config.maxHandoffs', 'config.maxHandoffsHint'],
  ['frictionThreshold', 1, 'config.frictionThreshold', 'config.frictionThresholdHint'],
  ['maxExecutorStepsPerHandoff', 0, 'config.checkpoint', 'config.checkpointHint'],
]

const INTEGER_RE = /^\d+$/
const MAX_SAFE = Number.MAX_SAFE_INTEGER

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function configToDraft(config) {
  return {
    autoReview: config.autoReview === true,
    maxHandoffsPerTurn: String(config.maxHandoffsPerTurn ?? ''),
    frictionThreshold: String(config.frictionThreshold ?? ''),
    enforcePlannerReadOnly: config.enforcePlannerReadOnly === true,
    maxExecutorStepsPerHandoff: String(config.maxExecutorStepsPerHandoff ?? ''),
    returnToPlannerOnUserMessage: config.returnToPlannerOnUserMessage === true,
    plannerAllowedTools: Array.isArray(config.plannerAllowedTools)
      ? config.plannerAllowedTools.join(', ')
      : '',
  }
}

function parseConfig(draft, t) {
  const config = {}
  for (const [key, labelKey, hintKey] of BOOLEAN_FIELDS) {
    config[key] = draft[key] === true
  }
  for (const [key, min, labelKey, hintKey] of NUMBER_FIELDS) {
    const raw = String(draft[key] ?? '').trim()
    if (!INTEGER_RE.test(raw)) {
      throw new Error(t('config.invalidInteger', { field: t(labelKey), hint: t(hintKey) }))
    }
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value < min) {
      throw new Error(t('config.invalidInteger', { field: t(labelKey), hint: t(hintKey) }))
    }
    config[key] = value
  }
  config.plannerAllowedTools = [...new Set(
    String(draft.plannerAllowedTools ?? '')
      .split(/[,\n]/)
      .map(name => name.trim())
      .filter(Boolean),
  )]
  return config
}

function setLineFor(config) {
  return [
    `/orchestrator config set autoReview=${config.autoReview}`,
    `maxHandoffsPerTurn=${config.maxHandoffsPerTurn}`,
    `frictionThreshold=${config.frictionThreshold}`,
    `enforcePlannerReadOnly=${config.enforcePlannerReadOnly}`,
    `maxExecutorStepsPerHandoff=${config.maxExecutorStepsPerHandoff}`,
    `returnToPlannerOnUserMessage=${config.returnToPlannerOnUserMessage}`,
    `plannerAllowedTools=${config.plannerAllowedTools.join(',')}`,
  ].join(' ')
}

function configFromReceipt(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('The configuration command returned invalid JSON.')
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('The configuration command returned an invalid object.')
  }
  return parsed
}

export function OrchestratorConfig({
  locked,
  onBack,
  reportFailure,
  runCommand,
  t,
}) {
  const idBase = useId()
  const firstFieldRef = useRef(null)
  const [initial, setInitial] = useState(null)
  const [draft, setDraft] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setLoadError(null)
    Promise.resolve()
      .then(() => runCommand('/orchestrator config'))
      .then((outcome) => {
        if (!outcome?.ok) throw new Error(outcome?.text || t('error.unknown'))
        const config = configFromReceipt(outcome.text ?? '')
        if (!alive) return
        setInitial(config)
        setDraft(configToDraft(config))
      })
      .catch((error) => {
        if (alive) setLoadError(messageOf(error))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [attempt])

  useEffect(() => {
    if (!loading && draft != null) firstFieldRef.current?.focus()
  }, [loading])

  const busy = saving || loading || locked
  const fieldDisabled = busy

  let nextConfig = null
  let validationError = null
  if (draft != null) {
    try {
      nextConfig = parseConfig(draft, t)
    } catch (error) {
      validationError = messageOf(error)
    }
  }
  const dirty = initial != null && nextConfig != null
    && JSON.stringify(nextConfig) !== JSON.stringify(initial)

  function updateField(key, value) {
    setNotice(null)
    setActionError(null)
    setDraft(previous => ({ ...previous, [key]: value }))
  }

  async function save() {
    if (busy) return
    if (validationError != null) {
      setActionError(validationError)
      return
    }
    if (!dirty) return
    setSaving(true)
    setNotice(null)
    setActionError(null)
    try {
      const outcome = await runCommand(setLineFor(nextConfig))
      if (!outcome?.ok) throw new Error(outcome?.text || t('error.unknown'))
      const saved = configFromReceipt(outcome.text ?? '')
      setInitial(saved)
      setDraft(configToDraft(saved))
      setNotice(t('config.saved'))
    } catch (error) {
      const message = t('config.saveFailed', { message: messageOf(error) })
      setActionError(message)
      if (typeof reportFailure === 'function') reportFailure(message)
    } finally {
      setSaving(false)
    }
  }

  async function reset() {
    if (busy) return
    setSaving(true)
    setNotice(null)
    setActionError(null)
    try {
      const outcome = await runCommand('/orchestrator config reset')
      if (!outcome?.ok) throw new Error(outcome?.text || t('error.unknown'))
      const restored = configFromReceipt(outcome.text ?? '')
      setInitial(restored)
      setDraft(configToDraft(restored))
      setNotice(t('config.resetDone'))
    } catch (error) {
      const message = t('config.saveFailed', { message: messageOf(error) })
      setActionError(message)
      if (typeof reportFailure === 'function') reportFailure(message)
    } finally {
      setSaving(false)
    }
  }

  function onSubmit(event) {
    event.preventDefault()
    void save()
  }

  return (
    <>
      <div className="dsh-orch-configHead">
        <button type="button" className="dsh-orch-back" onClick={onBack}>
          ← {t('config.back')}
        </button>
        <span className="dsh-orch-pickerTitle">{t('config.title')}</span>
      </div>
      {loading && <p className="dsh-orch-loading" role="status">{t('config.loading')}</p>}
      {!loading && loadError != null && (
        <div className="dsh-orch-callout" data-tone="error" role="alert">
          <span className="dsh-orch-errorText">{t('config.loadFailed', { message: loadError })}</span>
          <button
            type="button"
            className="dsh-orch-retry"
            disabled={busy}
            onClick={() => { setAttempt(value => value + 1) }}
          >
            {t('config.retry')}
          </button>
        </div>
      )}
      {!loading && loadError == null && draft != null && (
        <form className="dsh-orch-configForm" onSubmit={onSubmit}>
          <p className="dsh-orch-hint">{t('config.reloadNotice')}</p>

          {BOOLEAN_FIELDS.map(([key, labelKey, hintKey], index) => {
            const id = `${idBase}-${key}`
            return (
              <label key={key} className="dsh-orch-configCheck" htmlFor={id}>
                <input
                  id={id}
                  ref={index === 0 ? firstFieldRef : undefined}
                  type="checkbox"
                  checked={draft[key] === true}
                  disabled={fieldDisabled}
                  onChange={(event) => updateField(key, event.target.checked)}
                />
                <span className="dsh-orch-configCheckText">
                  <span className="dsh-orch-configLabel">{t(labelKey)}</span>
                  <span className="dsh-orch-configHint">{t(hintKey)}</span>
                </span>
              </label>
            )
          })}

          {NUMBER_FIELDS.map(([key, min, labelKey, hintKey]) => {
            const id = `${idBase}-${key}`
            return (
              <div key={key} className="dsh-orch-configField">
                <label className="dsh-orch-configLabel" htmlFor={id}>{t(labelKey)}</label>
                <input
                  id={id}
                  className="dsh-orch-configInput"
                  type="number"
                  inputMode="numeric"
                  min={min}
                  step="1"
                  value={draft[key]}
                  disabled={fieldDisabled}
                  aria-describedby={`${id}-hint`}
                  onChange={(event) => updateField(key, event.target.value)}
                />
                <span id={`${id}-hint`} className="dsh-orch-configHint">{t(hintKey)}</span>
              </div>
            )
          })}

          <div className="dsh-orch-configField">
            <label className="dsh-orch-configLabel" htmlFor={`${idBase}-plannerAllowedTools`}>
              {t('config.allowedTools')}
            </label>
            <input
              id={`${idBase}-plannerAllowedTools`}
              className="dsh-orch-configInput"
              type="text"
              value={draft.plannerAllowedTools}
              disabled={fieldDisabled}
              spellCheck={false}
              aria-describedby={`${idBase}-plannerAllowedTools-hint`}
              placeholder={t('config.allowedToolsPlaceholder')}
              onChange={(event) => updateField('plannerAllowedTools', event.target.value)}
            />
            <span id={`${idBase}-plannerAllowedTools-hint`} className="dsh-orch-configHint">
              {t('config.allowedToolsHint')}
            </span>
          </div>

          {validationError != null && (
            <p className="dsh-orch-callout" data-tone="error" role="alert">{validationError}</p>
          )}
          {actionError != null && (
            <p className="dsh-orch-callout" data-tone="error" role="alert">{actionError}</p>
          )}
          {notice != null && (
            <p className="dsh-orch-callout" data-tone="success" role="status">{notice}</p>
          )}

          <div className="dsh-orch-actions">
            <button
              type="submit"
              className="dsh-orch-primary"
              disabled={fieldDisabled || saving || !dirty || validationError != null}
            >
              {saving ? t('config.saving') : t('config.save')}
            </button>
            <button
              type="button"
              className="dsh-orch-secondary"
              disabled={fieldDisabled || saving}
              onClick={() => { void reset() }}
            >
              {t('config.reset')}
            </button>
          </div>
        </form>
      )}
    </>
  )
}
