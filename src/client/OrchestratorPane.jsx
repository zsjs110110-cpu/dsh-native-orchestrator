import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { h, Fragment } from './jsx.js'
import { sameModelDifferentEffort, selectionEquals } from '../routes.js'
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
} from './model-utils.js'
import { Style } from './Style.jsx'
import { OrchestratorConfig } from './OrchestratorConfig.jsx'

const EMPTY_GROUPS = []
const EMPTY_FAILURES = []
const TABBABLE_SELECTOR = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"]):not([disabled])'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function routesKey(planner, executor) {
  return `${planner == null ? '' : selectionToken(planner)}\u0000${executor == null ? '' : selectionToken(executor)}`
}

export function OrchestratorPane(props) {
  const addressedChild = props.useSession(snapshot => snapshot.subagent !== null)
  const listedChild = props.useSessions(state => state.byId[props.sessionId]?.origin === 'subagent')
  if (addressedChild || listedChild) return null
  return <PaneBody {...props} />
}

function PaneBody({
  sessionId,
  useProjection,
  locked,
  reportFailure,
  t,
  modelStore,
  refreshCatalog,
  runCommand,
}) {
  const view = useProjection('orchestrator')
  const modelSelection = useProjection('modelSelection')
  const directory = useSyncExternalStore(
    modelStore.subscribe,
    modelStore.getSnapshot,
    modelStore.getSnapshot,
  )

  const [draft, setDraft] = useState(null)
  const [picker, setPicker] = useState(null)
  const [query, setQuery] = useState('')
  const [pendingAction, setPendingAction] = useState(null)
  const [localError, setLocalError] = useState(null)
  const [localNotice, setLocalNotice] = useState(null)
  const [initialLoadError, setInitialLoadError] = useState(null)
  const [retryError, setRetryError] = useState(null)
  const [refreshedCatalog, setRefreshedCatalog] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)
  const localLoadError = retryError ?? initialLoadError

  const rootRef = useRef(null)
  const plannerRowRef = useRef(null)
  const executorRowRef = useRef(null)
  const searchRef = useRef(null)
  const pendingFocusRef = useRef(null)
  const didFocusRef = useRef(false)
  const initializedRef = useRef(false)
  const resumeFocusRef = useRef(null)
  const wasBusyRef = useRef(false)
  const directoryRef = useRef(null)
  const savedRoutesRef = useRef(null)
  const previousViewRef = useRef(view)
  const configButtonRef = useRef(null)
  const wasConfigOpenRef = useRef(false)

  directoryRef.current = directory
  const directoryGroups = directory?.groups ?? EMPTY_GROUPS
  const directoryFailures = directory?.failures ?? EMPTY_FAILURES
  const freshCatalog = refreshedCatalog != null
    && refreshedCatalog.baseGroups === directoryGroups
    && refreshedCatalog.baseFailures === directoryFailures
    ? refreshedCatalog
    : null
  const groups = freshCatalog?.groups ?? directoryGroups
  const failures = freshCatalog?.failures ?? directoryFailures
  const catalogStatus = freshCatalog != null ? 'ready' : (directory?.status ?? 'idle')
  const catalogError = freshCatalog != null ? null : (directory?.error ?? null)
  const lookup = useMemo(() => buildModelLookup(groups), [groups])
  const busy = pendingAction !== null || refreshing
  const viewStatus = view == null ? null : statusOf(view, t)
  const paused = Boolean(view?.enabled && (view.halted || view.suspended))

  useEffect(() => {
    let alive = true
    try {
      Promise.resolve(modelStore.load()).catch((error) => {
        if (alive) setInitialLoadError(messageOf(error))
      })
    } catch (error) {
      if (alive) setInitialLoadError(messageOf(error))
    }
    return () => { alive = false }
  }, [sessionId])

  useEffect(() => {
    if (initialLoadError != null && directory?.status === 'ready' && directory?.error == null) {
      setInitialLoadError(null)
    }
  }, [initialLoadError, directory?.status, directory?.error])

  useEffect(() => {
    if (initializedRef.current || draft !== null || view == null) return

    if (view.planner != null || view.executor != null) {
      initializedRef.current = true
      setDraft({
        planner: cloneSelection(view.planner),
        executor: cloneSelection(view.executor),
      })
      return
    }

    const catalogSettled = directory != null
      && (directory.status === 'ready' || directory.status === 'error' || directory.status === 'selecting')
    if (!catalogSettled && localLoadError == null) return
    const selectionSettled = modelSelection !== undefined
      || directory?.current != null
      || directory?.status === 'error'
      || localLoadError != null
    if (!selectionSettled) return

    const currentLookup = buildModelLookup(directory?.groups ?? [])
    let current = modelSelection === undefined
      ? null
      : (modelSelection?.next ?? modelSelection?.lastUsed ?? null)
    if (current == null) current = directory?.current ?? null

    let planner = cloneSelection(current)
    if (planner != null && planner.reasoningEffort === undefined) {
      const effort = defaultEffortFor(currentLookup, planner)
      if (effort !== undefined) planner = { ...planner, reasoningEffort: effort }
    }
    initializedRef.current = true
    setDraft({ planner, executor: null })
  }, [view, modelSelection, directory, localLoadError, draft])

  // 外部命令或另一入口改变了已保存路由时：草稿干净就跟过去，草稿有改动则保留，
  // 避免“看到的是旧路由、点启用却提交了别的东西”或悄悄覆盖未应用的选择。
  useEffect(() => {
    if (view == null) return
    const nextKey = routesKey(view.planner, view.executor)
    if (savedRoutesRef.current === null) {
      savedRoutesRef.current = nextKey
      return
    }
    if (savedRoutesRef.current === nextKey) return
    const previousKey = savedRoutesRef.current
    savedRoutesRef.current = nextKey
    if (draft != null && routesKey(draft.planner, draft.executor) === previousKey) {
      setDraft({
        planner: cloneSelection(view.planner),
        executor: cloneSelection(view.executor),
      })
    }
  }, [view, draft])

  useEffect(() => {
    const root = rootRef.current
    if (root == null) return

    if (!didFocusRef.current) {
      if (draft === null) return
      didFocusRef.current = true
      root.querySelector('[data-orch-nav]:not(:disabled)')?.focus()
      return
    }

    if (picker === null) {
      const role = pendingFocusRef.current
      pendingFocusRef.current = null
      const target = role === 'executor' ? executorRowRef.current : plannerRowRef.current
      target?.focus()
      return
    }

    if (picker.stage === 'model') {
      searchRef.current?.focus()
      return
    }

    const chosen = root.querySelector('[data-orch-option][aria-pressed="true"]:not(:disabled)')
    const first = root.querySelector('[data-orch-option]:not(:disabled)')
    ;(chosen ?? first)?.focus()
  }, [picker, draft])

  // 命令或目录刷新会让按钮短暂 disabled；浏览器这时会把焦点移回页面。
  // 结束后把焦点还给原控件，控件已不存在或仍不可用则落到面板内第一个可用项。
  useEffect(() => {
    if (busy) {
      wasBusyRef.current = true
      return
    }
    if (!wasBusyRef.current) return
    wasBusyRef.current = false
    const root = rootRef.current
    if (root == null) return
    const target = resumeFocusRef.current
    resumeFocusRef.current = null
    if (target != null && target.isConnected && root.contains(target) && !target.disabled) {
      target.focus()
      return
    }
    const fallback = root.querySelector('[data-orch-nav]:not(:disabled)')
      ?? root.querySelector('button:not(:disabled), input:not(:disabled)')
    fallback?.focus()
  }, [busy])

  // RPC 先返回、projection 后到的情况：按钮随后才 disabled 或卸载，busy 已经为 false。
  // 焦点因此掉到 body 时，在 view 落地后补一次面板内焦点。
  useEffect(() => {
    const previousView = previousViewRef.current
    previousViewRef.current = view
    if (previousView === view || wasBusyRef.current) return
    const root = rootRef.current
    if (root == null) return
    const active = document.activeElement
    if (active != null && active !== document.body) return
    const fallback = root.querySelector('[data-orch-nav]:not(:disabled)')
      ?? root.querySelector('button:not(:disabled), input:not(:disabled)')
    fallback?.focus()
  }, [view])

  useEffect(() => {
    if (wasConfigOpenRef.current && !configOpen) configButtonRef.current?.focus()
    wasConfigOpenRef.current = configOpen
  }, [configOpen])

  function openPicker(role) {
    if (locked || busy) return
    pendingFocusRef.current = role
    setQuery('')
    setPicker({ role, stage: 'model' })
  }

  function closePicker(role) {
    pendingFocusRef.current = role ?? null
    setPicker(null)
  }

  function setRoleSelection(role, selection) {
    setLocalNotice(null)
    setDraft(previous => (previous == null ? previous : { ...previous, [role]: selection }))
  }

  function chooseModel(group, model) {
    if (picker == null || locked || busy) return
    const role = picker.role
    const efforts = model.reasoning?.efforts
    if (Array.isArray(efforts) && efforts.length > 0) {
      const existing = draft?.[role] ?? null
      let initialEffort = model.reasoning.defaultEffort ?? null
      if (existing != null && existing.provider === group.id && existing.model === model.id) {
        initialEffort = existing.reasoningEffort ?? model.reasoning.defaultEffort ?? null
      }
      setPicker({
        role,
        stage: 'effort',
        providerId: group.id,
        providerName: group.name,
        model,
        initialEffort,
      })
      return
    }
    setRoleSelection(role, { provider: group.id, model: model.id })
    closePicker(role)
  }

  function chooseEffort(effort) {
    if (picker?.stage !== 'effort' || locked || busy) return
    const selection = { provider: picker.providerId, model: picker.model.id }
    if (effort !== undefined && effort !== null) selection.reasoningEffort = effort
    setRoleSelection(picker.role, selection)
    closePicker(picker.role)
  }

  async function retryCatalog() {
    if (refreshing) return
    const root = rootRef.current
    const active = document.activeElement
    resumeFocusRef.current = root != null && active != null && root.contains(active) ? active : null
    const before = directoryRef.current
    const baseGroups = before?.groups ?? EMPTY_GROUPS
    const baseFailures = before?.failures ?? EMPTY_FAILURES
    setRefreshing(true)
    setRetryError(null)
    try {
      const fresh = await refreshCatalog()
      if (fresh?.shared === true) {
        setRefreshedCatalog(null)
        return
      }
      const current = directoryRef.current
      const currentGroups = current?.groups ?? EMPTY_GROUPS
      const currentFailures = current?.failures ?? EMPTY_FAILURES
      if (currentGroups !== baseGroups || currentFailures !== baseFailures) {
        // 请求期间宿主已推送更新的目录快照，丢弃旧响应，避免用旧数据覆盖新目录。
        return
      }
      setRefreshedCatalog({
        groups: fresh.groups,
        failures: fresh.failures,
        // 只覆盖本次请求发出时的目录内容；无关的 selected/pending 更新不会让它失效。
        baseGroups,
        baseFailures,
      })
      // fallback 刷新成功说明已拿到可用目录，即使宿主缓存的初次加载错误仍在，也不应继续挡住它。
      setInitialLoadError(null)
    } catch (error) {
      setRetryError(messageOf(error))
    } finally {
      setRefreshing(false)
    }
  }

  async function sendCommand(action, line) {
    const root = rootRef.current
    const active = document.activeElement
    resumeFocusRef.current = root != null && active != null && root.contains(active) ? active : null
    setPendingAction(action)
    setLocalError(null)
    setLocalNotice(null)
    try {
      const outcome = await runCommand(line)
      if (!outcome?.ok) throw new Error(outcome?.text || t('error.unknown'))
      const receipt = typeof outcome.text === 'string' ? outcome.text.trim() : ''
      setLocalNotice(receipt.length > 0 ? receipt : null)
      return true
    } catch (error) {
      const text = t('error.command', { message: messageOf(error) })
      setLocalError(text)
      reportFailure(text)
      return false
    } finally {
      setPendingAction(null)
    }
  }

  const planner = draft?.planner ?? null
  const executor = draft?.executor ?? null
  const validDraft = planner != null && executor != null && !selectionEquals(planner, executor)
  const invalidReason = draft == null
    ? null
    : (planner == null || executor == null)
      ? 'chooseBoth'
      : selectionEquals(planner, executor) ? 'identical' : null
  const draftChanged = !selectionEquals(planner, view?.planner ?? null)
    || !selectionEquals(executor, view?.executor ?? null)
  const activeUnchanged = Boolean(view?.enabled && !paused && !draftChanged)
  const primaryDisabled = locked || busy || !validDraft || activeUnchanged
  const showReapply = Boolean(view?.enabled && validDraft && draftChanged)
  const sameModelNote = validDraft && sameModelDifferentEffort(planner, executor)

  let primaryLabel = t('action.enable')
  if (busy && pendingAction === 'save') primaryLabel = t('action.working')
  else if (view?.enabled) {
    if (paused) primaryLabel = draftChanged ? t('action.apply') : t('action.resume')
    else primaryLabel = draftChanged ? t('action.apply') : t('action.applied')
  }

  function submitDraft() {
    if (primaryDisabled || draft == null) return
    const line = draftChanged
      ? `/orchestrator on planner=${selectionToken(planner)} executor=${selectionToken(executor)}`
      : '/orchestrator on'
    void sendCommand('save', line)
  }

  async function turnOff() {
    if (locked || busy || !view?.enabled) return
    const ok = await sendCommand('off', '/orchestrator off')
    if (ok && view != null) {
      // 关闭后回到已保存路由，避免把未应用的草稿留到下一次“启用”时意外提交。
      setDraft({
        planner: cloneSelection(view.planner),
        executor: cloneSelection(view.executor),
      })
    }
  }

  function onPaneKeyDown(event) {
    if (event.nativeEvent?.isComposing) return

    if (event.key === 'Tab') {
      const root = rootRef.current
      if (root == null) return
      event.preventDefault()
      event.stopPropagation()
      const tabbables = Array.from(root.querySelectorAll(TABBABLE_SELECTOR))
        .filter(element => element.tabIndex >= 0)
      if (tabbables.length === 0) return
      const active = document.activeElement
      let index = tabbables.indexOf(active)
      if (index === -1) index = event.shiftKey ? 0 : tabbables.length - 1
      index = (index + (event.shiftKey ? -1 : 1) + tabbables.length) % tabbables.length
      tabbables[index]?.focus()
      return
    }

    if (event.key === 'Escape' && configOpen) {
      event.preventDefault()
      event.stopPropagation()
      setConfigOpen(false)
      return
    }

    if (event.key === 'Escape' && picker != null) {
      event.preventDefault()
      event.stopPropagation()
      if (picker.stage === 'effort') setPicker({ role: picker.role, stage: 'model' })
      else closePicker(picker.role)
      return
    }

    if (configOpen) return

    if ((event.key === 'Home' || event.key === 'End')
      && (event.target?.tagName === 'INPUT' || event.target?.tagName === 'TEXTAREA' || event.target?.isContentEditable === true)) {
      return
    }

    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
      return
    }

    const root = rootRef.current
    if (root == null) return
    const search = searchRef.current
    const nav = Array.from(root.querySelectorAll('[data-orch-nav]:not(:disabled)'))
    const items = search == null ? nav : [search, ...nav]
    const index = items.indexOf(document.activeElement)
    if (index === -1) return

    event.preventDefault()
    event.stopPropagation()
    let next = index
    if (event.key === 'ArrowDown') next = (index + 1) % items.length
    else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    items[next]?.focus()
  }

  function renderMain() {
    const plannerDisplay = selectionDisplay(planner, lookup, t)
    const executorDisplay = selectionDisplay(executor, lookup, t)
    const blocked = locked || busy
    const nextRole = roleLabel(view.nextRole, t)
    const lastRole = roleLabel(view.lastRole, t)
    const catalogBlocked = localLoadError != null || catalogError != null
    const catalogMessage = catalogBlocked
      ? t('picker.loadFailed', { message: localLoadError ?? catalogError ?? t('error.unknown') })
      : (!validDraft && failures.length > 0 ? t('pane.catalogPartial') : null)

    return (
      <>
        <button
          ref={plannerRowRef}
          type="button"
          className="dsh-orch-route"
          data-orch-nav=""
          disabled={blocked}
          title={`${t('field.planner')} · ${plannerDisplay.full}`}
          aria-label={`${t('field.planner')}: ${planner == null ? t('choose') : selectionToken(planner)}`}
          onClick={() => openPicker('planner')}
        >
          <span className="dsh-orch-routeCopy">
            <span className="dsh-orch-routeRole">{t('field.planner')}</span>
            <span className="dsh-orch-routeValue">
              {plannerDisplay.name}{plannerDisplay.meta == null ? '' : ` · ${plannerDisplay.meta}`}
            </span>
            {planner != null && <span className="dsh-orch-routeProvider">{planner.provider}</span>}
          </span>
          <span className="dsh-orch-chevron" aria-hidden="true">›</span>
        </button>

        <button
          ref={executorRowRef}
          type="button"
          className="dsh-orch-route"
          data-orch-nav=""
          disabled={blocked}
          title={`${t('field.executor')} · ${executorDisplay.full}`}
          aria-label={`${t('field.executor')}: ${executor == null ? t('choose') : selectionToken(executor)}`}
          onClick={() => openPicker('executor')}
        >
          <span className="dsh-orch-routeCopy">
            <span className="dsh-orch-routeRole">{t('field.executor')}</span>
            <span className="dsh-orch-routeValue">
              {executorDisplay.name}{executorDisplay.meta == null ? '' : ` · ${executorDisplay.meta}`}
            </span>
            {executor != null && <span className="dsh-orch-routeProvider">{executor.provider}</span>}
          </span>
          <span className="dsh-orch-chevron" aria-hidden="true">›</span>
        </button>

        {invalidReason != null && (
          <p className="dsh-orch-hint" data-tone="warn" role="status">
            {t(invalidReason === 'chooseBoth' ? 'pane.chooseBoth' : 'pane.identical')}
          </p>
        )}
        {sameModelNote && <p className="dsh-orch-hint">{t('pane.sameModel')}</p>}
        {showReapply && <p className="dsh-orch-hint" id="dsh-orch-reapply-hint">{t('pane.reapply')}</p>}
        {catalogMessage != null && (
          <p className="dsh-orch-callout" data-tone="warn" role="status">
            <span className="dsh-orch-errorText">{catalogMessage}</span>
            <button
              type="button"
              className="dsh-orch-retry"
              data-orch-nav=""
              disabled={locked || busy}
              onClick={retryCatalog}
            >
              {refreshing ? t('picker.refreshing') : t('picker.refresh')}
            </button>
          </p>
        )}

        {view.enabled && (
          <div className="dsh-orch-stateBox">
            <div className="dsh-orch-stateRow">
              <span>{t('pane.roleLine', { next: nextRole, last: lastRole })}</span>
            </div>
            <div className="dsh-orch-stateRow">
              <span>{t('pane.handoffs', { count: view.handoffCount, max: view.maxHandoffsPerTurn })}</span>
              <span>{view.autoReview ? t('pane.autoReviewOn') : t('pane.autoReviewOff')}</span>
            </div>
            <div>
              <span className="dsh-orch-planLabel">{t('pane.planLabel')}</span>
              <span className="dsh-orch-planText" data-empty={view.planPreview == null ? 'true' : 'false'}>
                {view.planPreview ?? t('pane.planNone')}
              </span>
            </div>
            {view.suspended && <p className="dsh-orch-callout" data-tone="warn">{t('pane.suspended')}</p>}
            {view.halted && (
              <p className="dsh-orch-callout" data-tone="warn">
                {t('pane.halted', { message: view.haltedMessage ?? '' })}
              </p>
            )}
          </div>
        )}

        {localError != null && (
          <p className="dsh-orch-callout" data-tone="error" role="alert">{localError}</p>
        )}
        {localNotice != null && (
          <p className="dsh-orch-callout dsh-orch-notice" data-tone="warn" role="status">{localNotice}</p>
        )}

        <div className="dsh-orch-actions">
          <button
            type="button"
            className="dsh-orch-primary"
            data-orch-nav=""
            disabled={primaryDisabled}
            aria-describedby={showReapply ? 'dsh-orch-reapply-hint' : undefined}
            onClick={submitDraft}
          >
            {primaryLabel}
          </button>
          {view.enabled && (
            <button
              type="button"
              className="dsh-orch-secondary"
              data-orch-nav=""
              disabled={locked || busy}
              onClick={turnOff}
            >
              {pendingAction === 'off' ? t('action.working') : t('action.off')}
            </button>
          )}
        </div>

        <button
          ref={configButtonRef}
          type="button"
          className="dsh-orch-configLink"
          data-orch-nav=""
          disabled={locked || busy}
          onClick={() => { setConfigOpen(true) }}
        >
          {t('config.open')}
        </button>

        {view.enabled && (
          <p className="dsh-orch-promptOnly">
            {view.enforcePlannerReadOnly === false ? t('pane.promptOnly') : t('pane.guardOn')}
          </p>
        )}
      </>
    )
  }

  function renderModelPicker(currentPicker) {
    const role = currentPicker.role
    const title = role === 'planner' ? t('picker.choosePlanner') : t('picker.chooseExecutor')
    const loading = catalogStatus === 'idle' || catalogStatus === 'loading'
    const errorText = localLoadError
      ?? catalogError
      ?? (catalogStatus === 'error' ? t('error.unknown') : null)
    const filtered = filterModelGroups(groups, query)
    const selected = draft?.[role] ?? null

    return (
      <>
        <div className="dsh-orch-pickerHead">
          <button type="button" className="dsh-orch-back" onClick={() => closePicker(role)}>
            ← {t('picker.back')}
          </button>
          <span className="dsh-orch-pickerTitle">{title}</span>
        </div>
        <input
          ref={searchRef}
          className="dsh-orch-search"
          type="text"
          role="searchbox"
          aria-label={t('picker.search')}
          placeholder={t('picker.search')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => { setQuery(event.target.value) }}
        />
        {errorText != null && (
          <p className="dsh-orch-callout" data-tone="error" role="alert">
            <span className="dsh-orch-errorText">
              {t('picker.loadFailed', { message: errorText })}
            </span>
            <button
              type="button"
              className="dsh-orch-retry"
              data-orch-nav=""
              disabled={locked || busy || loading}
              onClick={retryCatalog}
            >
              {refreshing ? t('picker.refreshing') : t('picker.retry')}
            </button>
          </p>
        )}
        {loading && <p className="dsh-orch-loading" role="status">{t('picker.loading')}</p>}
        {!loading && filtered.length > 0 && (
          <div className="dsh-orch-list" role="group" aria-label={title}>
            {filtered.map(group => (
              <div className="dsh-orch-group" key={group.id} role="group" aria-label={group.name}>
                <div className="dsh-orch-groupName">{group.name}</div>
                {group.models.map((model) => {
                  const checked = selected != null
                    && selected.provider === group.id
                    && selected.model === model.id
                  return (
                    <button
                      key={model.id}
                      type="button"
                      className="dsh-orch-option"
                      data-orch-nav=""
                      data-orch-option=""
                      aria-pressed={checked}
                      aria-label={`${model.name} · ${group.name}`}
                      disabled={locked || busy}
                      title={model.description ?? selectionKey({ provider: group.id, model: model.id })}
                      onClick={() => chooseModel(group, model)}
                    >
                      <span className="dsh-orch-optionName">{model.name}</span>
                      <span className="dsh-orch-check" aria-hidden="true">{checked ? '✓' : ''}</span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        )}
        {!loading && errorText == null && filtered.length === 0 && (
          <p className="dsh-orch-loading" role="status">
            {groups.some(group => (group.models?.length ?? 0) > 0) && query.trim().length > 0
              ? t('picker.noModels')
              : t('picker.empty')}
          </p>
        )}
        {failures.map(failure => (
          <p className="dsh-orch-callout" data-tone="warn" key={failure.id}>
            {t('picker.providerFailed', {
              name: failure.name || failure.id,
              message: failure.message,
            })}
          </p>
        ))}
        {failures.length > 0 && errorText == null && (
          <div className="dsh-orch-retryRow">
            <button
              type="button"
              className="dsh-orch-retry"
              data-orch-nav=""
              disabled={locked || busy}
              onClick={retryCatalog}
            >
              {refreshing ? t('picker.refreshing') : t('picker.refresh')}
            </button>
          </div>
        )}
      </>
    )
  }

  function renderEffortPicker(currentPicker) {
    const model = currentPicker.model
    const reasoning = model.reasoning
    const efforts = Array.isArray(reasoning?.efforts) ? reasoning.efforts : []
    const options = []
    if (reasoning?.defaultEffort === undefined) {
      options.push({ key: 'provider-default', effort: undefined, label: t('picker.defaultEffort') })
    }
    for (const effort of efforts) {
      options.push({ key: `effort:${effort.id}`, effort: effort.id, label: effort.name })
    }
    const initial = currentPicker.initialEffort ?? null
    const title = t('picker.effortTitle', {
      model: model.name,
      provider: currentPicker.providerName,
    })

    return (
      <>
        <div className="dsh-orch-pickerHead">
          <button
            type="button"
            className="dsh-orch-back"
            onClick={() => { setPicker({ role: currentPicker.role, stage: 'model' }) }}
          >
            ← {t('picker.back')}
          </button>
          <span className="dsh-orch-pickerTitle">{title}</span>
        </div>
        {options.length === 0
          ? <p className="dsh-orch-loading">{t('picker.noEffortShort')}</p>
          : (
            <div className="dsh-orch-list" role="group" aria-label={title}>
              {options.map((option) => {
                const checked = (option.effort ?? null) === initial
                return (
                  <button
                    key={option.key}
                    type="button"
                    className="dsh-orch-option"
                    data-orch-nav=""
                    data-orch-option=""
                    aria-pressed={checked}
                    disabled={locked || busy}
                    onClick={() => { chooseEffort(option.effort) }}
                  >
                    <span className="dsh-orch-optionName">{option.label}</span>
                    <span className="dsh-orch-check" aria-hidden="true">{checked ? '✓' : ''}</span>
                  </button>
                )
              })}
            </div>
          )}
      </>
    )
  }

  return (
    <>
      <Style />
      <div ref={rootRef} className="dsh-orch-pane" onKeyDown={onPaneKeyDown}>
        {view != null && (
          <div className="dsh-orch-paneHead">
            <span className="dsh-orch-paneTitle">{t('title')}</span>
            {viewStatus != null && (
              <span className="dsh-orch-badge" data-tone={viewStatus.tone} title={viewStatus.label} role="status">
                <span className="dsh-orch-badgeDot" aria-hidden="true" />
                <span>{viewStatus.label}</span>
              </span>
            )}
          </div>
        )}
        {configOpen
          ? (
            <OrchestratorConfig
              locked={locked}
              t={t}
              reportFailure={reportFailure}
              runCommand={runCommand}
              onBack={() => { setConfigOpen(false) }}
            />
          )
          : view == null || draft == null
            ? <p className="dsh-orch-loading" role="status">{t('loading')}</p>
            : picker == null
              ? renderMain()
              : picker.stage === 'model'
                ? renderModelPicker(picker)
                : renderEffortPicker(picker)}
      </div>
    </>
  )
}
