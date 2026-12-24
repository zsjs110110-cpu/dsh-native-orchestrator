export const CSS = `
.dsh-orch-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  height: 34px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 20px;
  text-align: start;
  cursor: pointer;
}
.dsh-orch-summary:disabled { opacity: .5; cursor: default; }
.dsh-orch-summary:focus-visible { outline: none; background: var(--dsw-alias-interactive-bg-hover); }
.dsh-orch-summaryLabel { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsh-orch-summaryState { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
.dsh-orch-summaryChevron { flex: none; color: var(--dsw-alias-label-tertiary); font-size: 14px; line-height: 1; }

.dsh-orch-pane {
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 2px 2px 4px;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 18px;
}
.dsh-orch-paneHead { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 4px 2px; min-width: 0; }
.dsh-orch-paneTitle { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 13px; font-weight: 600; line-height: 20px; }
.dsh-orch-badge { flex: none; display: inline-flex; align-items: center; gap: 4px; max-width: 62%; overflow: hidden; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 18px; white-space: nowrap; text-overflow: ellipsis; }
.dsh-orch-badgeDot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.dsh-orch-badge[data-tone="on"] { color: var(--dsw-alias-state-success-primary); }
.dsh-orch-badge[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }

.dsh-orch-route {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 5px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.dsh-orch-routeCopy { display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0; }
.dsh-orch-routeRole { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 14px; }
.dsh-orch-routeValue { overflow: hidden; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 18px; white-space: nowrap; text-overflow: ellipsis; }
.dsh-orch-routeProvider { overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 14px; white-space: nowrap; text-overflow: ellipsis; }
.dsh-orch-chevron { flex: none; color: var(--dsw-alias-label-tertiary); font-size: 14px; line-height: 1; }

.dsh-orch-hint { margin: 0; padding: 0 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
.dsh-orch-hint[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
.dsh-orch-hint[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.dsh-orch-stateBox { display: flex; flex-direction: column; gap: 4px; padding: 7px 4px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
.dsh-orch-stateRow { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 17px; }
.dsh-orch-stateMain { color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.dsh-orch-planLabel { display: block; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 15px; }
.dsh-orch-planText { display: block; margin-top: 1px; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
.dsh-orch-planText[data-empty="true"] { color: var(--dsw-alias-label-secondary); }
.dsh-orch-callout { margin: 0; padding: 0 4px; font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
.dsh-orch-callout[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
.dsh-orch-callout[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.dsh-orch-callout[data-tone="success"] { color: var(--dsw-alias-state-success-primary); }
.dsh-orch-notice { white-space: pre-line; }
.dsh-orch-promptOnly { margin: 0; padding: 0 4px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 15px; overflow-wrap: anywhere; }

.dsh-orch-actions { display: flex; align-items: center; gap: 6px; padding-top: 2px; }
.dsh-orch-primary {
  flex: 1;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-brand-primary);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-brand-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
}
.dsh-orch-secondary {
  flex: none;
  min-height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
}
.dsh-orch-primary:disabled, .dsh-orch-secondary:disabled { opacity: .45; cursor: default; }
.dsh-orch-configLink { align-self: flex-start; min-height: 26px; padding: 0 4px; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 18px; text-decoration: underline; cursor: pointer; }
.dsh-orch-configLink:disabled { opacity: .45; cursor: default; text-decoration: none; }
.dsh-orch-primary:focus-visible, .dsh-orch-secondary:focus-visible, .dsh-orch-route:focus-visible, .dsh-orch-option:focus-visible, .dsh-orch-back:focus-visible, .dsh-orch-search:focus-visible, .dsh-orch-retry:focus-visible, .dsh-orch-configLink:focus-visible, .dsh-orch-configInput:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsh-orch-option:focus-visible, .dsh-orch-back:focus-visible { outline-offset: -2px; }

.dsh-orch-pickerHead, .dsh-orch-configHead { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dsh-orch-back { flex: none; min-height: 28px; padding: 0 4px; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }
.dsh-orch-pickerTitle { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 12px; font-weight: 500; line-height: 18px; }
.dsh-orch-search {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}
.dsh-orch-search::placeholder { color: var(--dsw-alias-label-secondary); opacity: 1; }
.dsh-orch-list { display: flex; flex-direction: column; gap: 2px; min-height: 0; max-height: 280px; overflow-y: auto; padding-right: 1px; }
.dsh-orch-group { margin: 4px 0 0; }
.dsh-orch-group:first-child { margin-top: 0; }
.dsh-orch-groupName { padding: 2px 8px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; overflow-wrap: anywhere; }
.dsh-orch-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 18px;
  text-align: start;
  cursor: pointer;
}
.dsh-orch-option[aria-pressed="true"] { color: var(--dsw-alias-brand-primary); font-weight: 500; }
.dsh-orch-optionName { min-width: 0; overflow-wrap: anywhere; }
.dsh-orch-check { flex: none; min-width: 12px; color: var(--dsw-alias-brand-primary); font-size: 12px; line-height: 18px; text-align: end; }
.dsh-orch-loading { margin: 0; padding: 4px 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 17px; }
.dsh-orch-retry { flex: none; margin-left: 4px; padding: 0 4px; border: 0; border-radius: 4px; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; font-size: 12px; line-height: 18px; text-decoration: underline; cursor: pointer; }
.dsh-orch-retry:disabled { opacity: .45; cursor: default; text-decoration: none; }
.dsh-orch-retryRow { display: flex; align-items: center; padding: 0 4px; }
.dsh-orch-errorText { overflow-wrap: anywhere; }

.dsh-orch-configForm { display: flex; flex-direction: column; gap: 8px; min-height: 0; max-height: 360px; overflow-y: auto; padding-right: 1px; }
.dsh-orch-configField { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 0 4px; }
.dsh-orch-configCheck { display: flex; align-items: flex-start; gap: 8px; padding: 4px; border-radius: 6px; cursor: pointer; }
.dsh-orch-configCheck input { flex: none; margin: 2px 0 0; accent-color: var(--dsw-alias-brand-primary); }
.dsh-orch-configCheck:has(input:disabled) { cursor: default; opacity: .65; }
.dsh-orch-configCheckText { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.dsh-orch-configLabel { color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; line-height: 17px; }
.dsh-orch-configHint { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 15px; overflow-wrap: anywhere; }
.dsh-orch-configInput { box-sizing: border-box; width: 100%; height: 30px; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 18px; }
.dsh-orch-configInput::placeholder { color: var(--dsw-alias-label-secondary); opacity: 1; }
.dsh-orch-configInput:disabled { opacity: .55; }

@media (hover: hover) {
  .dsh-orch-summary:not(:disabled):hover,
  .dsh-orch-secondary:not(:disabled):hover,
  .dsh-orch-back:hover,
  .dsh-orch-retry:hover,
  .dsh-orch-configLink:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
  .dsh-orch-route:not(:disabled):hover,
  .dsh-orch-primary:not(:disabled):hover,
  .dsh-orch-option:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); }
  .dsh-orch-primary:not(:disabled):hover { color: var(--dsw-alias-brand-primary); }
}
`
