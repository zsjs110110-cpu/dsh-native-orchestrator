import { h, Fragment } from './jsx.js'
import { statusOf } from './model-utils.js'
import { Style } from './Style.jsx'

export function OrchestratorSummary(props) {
  const addressedChild = props.useSession(snapshot => snapshot.subagent !== null)
  const listedChild = props.useSessions(state => state.byId[props.sessionId]?.origin === 'subagent')
  if (addressedChild || listedChild) return null
  return <SummaryBody {...props} />
}

function SummaryBody({ useProjection, locked, openPane, t }) {
  const view = useProjection('orchestrator')
  if (view == null) return null
  const status = statusOf(view, t)
  return (
    <>
      <Style />
      <button
        type="button"
        role="menuitem"
        className="dsh-orch-summary"
        data-model-menu-pane="orchestrator"
        disabled={locked}
        onClick={() => { openPane({ key: 'orchestrator', title: t('title') }) }}
      >
        <span className="dsh-orch-summaryLabel">{t('title')}</span>
        <span className="dsh-orch-summaryState">{status.label}</span>
        <span className="dsh-orch-summaryChevron" aria-hidden="true">›</span>
      </button>
    </>
  )
}
