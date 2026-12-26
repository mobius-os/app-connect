import { useState, useEffect, useRef, useCallback } from 'react'
import { ChevronDown, Desktop, Pencil, Plus } from '@openai/apps-sdk-ui/components/Icon'
import {
  activeCommands,
  appendTail,
  cancelCommandPath,
  disconnectPresentation,
  outputPage,
  outputPath,
  runnerUpdateFeedback,
  statusOf,
  platformLabel,
  appVisible,
  onAppVisibilityChange,
} from './connect-state.mjs'
import { ServerError, failureMessage, responseError, responseErrorData, serverError } from './connect-api.mjs'
import { CopyCommand, InlineActionConfirm, useAction, usePolledList } from './connect-ui.jsx'
import BrowserAccessSection, { SharedWithMe, useSharedDirectory } from './BrowserAccessSection.jsx'

const DISCONNECT_COMMAND = 'python3 ~/.mobius-connect/runner.py --uninstall'
const DEFAULT_MACHINE_NAME = 'My machine'
// An offline outbound access, by the platform's saved status: [label, pill class].
// Only a starting runner is Connecting; a revoke in flight or done never restarts.
const OUTBOUND_STATUS = new Map([
  ['connecting', ['Connecting…', 'wait']],
  ['active', ['Connecting…', 'wait']],
  ['error', ['Stopped', 'wait']],
  ['ended', ['Ended', '']],
  ['revoking', ['Revoking…', '']],
  ['revoked', ['Revoked', '']],
])

// Where accepted access is ended. Notices name the control and its section
// rather than "below": the machines list may not be loaded when they show.
const REVOKE_THERE = 'with Revoke access on their machine under “Can control this Möbius”'

// What the platform says happened to a delivered offer, by its saved state.
const SENT_OUTCOME = new Map([
  ['pending', who => `Offer sent to ${who}. They’ll get access once they accept it in their Connect.`],
  ['redeeming', who => `${who} is accepting the offer now. Their access shows below once it connects.`],
  ['connected', who => `${who} already accepted the offer. To end their access, use Revoke access on their machine under “Can control this Möbius”.`],
  ['withdrawn', who => `The offer reached ${who} but was withdrawn meanwhile. If they accepted it first, withdrawing doesn’t remove their access; end it ${REVOKE_THERE}.`],
])

const CSS = `
  * { box-sizing: border-box; }
  ::selection { background: color-mix(in srgb, var(--accent) 38%, transparent); color: var(--text); }
  * { scrollbar-width: none; }
  *::-webkit-scrollbar { display: none; }
  .cn-root {
    --cn-violet: var(--accent); --cn-mint: var(--green);
    /* Hosts before the text and fill roles need contrast-adjusted base colours. */
    --cn-ok-text: var(--green-text, color-mix(in srgb, var(--green), var(--text) 55%));
    --cn-warn-text: var(--warning-text, var(--warning, var(--text)));
    --cn-error-text: var(--danger-text, color-mix(in srgb, var(--danger), var(--text) 40%));
    --cn-violet-text: var(--accent-text, color-mix(in srgb, var(--accent), var(--text) 40%));
    --cn-accent-fill: var(--accent-fill, color-mix(in srgb, var(--accent) 78%, black));
    --cn-danger-fill: var(--danger-fill, color-mix(in srgb, var(--danger) 70%, black));
    min-height: 100%; color: var(--text); background: var(--bg); font-family: var(--font);
  }
  .cn-head { width: 100%; background: var(--bg); }
  .cn-head-inner { position: relative; width: min(760px, 100%); margin: 0 auto; display: flex; align-items: center; gap: 10px; padding: max(16px, env(safe-area-inset-top)) 16px 6px; }
  .cn-mark { flex: none; width: 30px; height: 30px; border-radius: 8px; display: block; object-fit: contain; }
  .cn-head-copy { min-width: 0; }
  .cn-title { margin: 0; font-size: 19px; font-weight: 720; letter-spacing: -.018em; line-height: 1; }
  .cn-shell { width: min(728px, calc(100% - 32px)); margin: 0 auto; padding: 0 0 64px; }

  /* News tabs: plain text in their own row with one hairline below; the selected one is underlined in the text colour,
     inset to the label. Weight never changes, so nothing shifts. The first tab's padding hangs into the gutter so its
     label lines up with the content. */
  .cn-tabs { display: flex; gap: 6px; margin: 0 0 24px; border-bottom: 1px solid var(--border); }
  .cn-tab { position: relative; display: inline-flex; align-items: center; gap: 7px; min-height: 48px; padding: 0 8px; border: 0; color: var(--muted); background: transparent; font: 600 14px var(--font); cursor: pointer; touch-action: manipulation; user-select: none; transition: color .15s; }
  .cn-tab:first-child { margin-left: -8px; }
  .cn-tab::after { content: ''; position: absolute; left: 8px; right: 8px; bottom: -1px; z-index: 1; height: 2px; border-radius: 2px 2px 0 0; }
  .cn-tab[aria-selected="true"] { color: var(--text); }
  .cn-tab[aria-selected="true"]::after { background: var(--text); }
  @media (hover: hover) {
    .cn-tab[aria-selected="false"]:hover { color: var(--text); }
  }
  .cn-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -4px; border-radius: 8px; }
  .cn-tab-badge { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; color: var(--accent-fg); background: var(--cn-accent-fill); font-size: 12px; font-variant-numeric: tabular-nums; }
  .cn-tab-panel[hidden] { display: none; }
  .cn-shared-panel > .cn-section:first-child { margin-top: 0; padding-top: 0; }
  .cn-shared-actions { display: flex; align-items: center; gap: 8px; flex: none; }
  .cn-section { padding-top: 32px; margin-top: 34px; }
  .cn-section-first { padding-top: 0; margin-top: 0; }
  .cn-section-head { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin: 0 0 14px; }
  .cn-section-heading { display: flex; align-items: center; min-width: 0; gap: 9px; }
  .cn-secttitle { margin: 0; color: var(--text); font-size: 15px; font-weight: 710; letter-spacing: -.01em; }
  .cn-count { color: var(--muted); font-size: 12px; font-weight: 680; font-variant-numeric: tabular-nums; }
  .cn-list { position: relative; overflow: visible; border-top: 1px solid var(--border); }
  .cn-empty-row { min-height: 76px; display: flex; align-items: center; justify-content: center; border: 1px dashed color-mix(in srgb, var(--border) 85%, transparent); border-radius: 15px; color: var(--muted); font-size: 13px; }

  .cn-field { min-width: 0; }
  .cn-label { display: block; margin: 0 0 7px 1px; color: var(--muted); font-size: 12px; font-weight: 650; }
  .cn-input { width: 100%; height: 40px; padding: 0 13px; border: 1px solid var(--border); border-radius: 11px; color: var(--text); background: var(--bg); caret-color: var(--cn-violet); font: 14px var(--font); }
  .cn-input::placeholder { color: color-mix(in srgb, var(--muted) 78%, transparent); }
  .cn-input:focus { outline: none; border-color: var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); box-shadow: 0 0 0 1px var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); }
  /* Möbius's question-block Submit: one 36px size for every text button, natural width; a coarse pointer gets a 44px band. */
  .cn-btn { position: relative; width: fit-content; min-height: var(--card-action-height, 36px); display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 var(--card-action-pad, 16px); border: 1px solid var(--btn-edge, color-mix(in srgb, var(--text) 12%, transparent)); border-radius: var(--card-action-radius, 9px); background: var(--btn-fill, var(--surface-2)); color: var(--text); font: 600 var(--card-action-font, 14px)/1.2 var(--font); cursor: pointer; white-space: nowrap; transition: background 160ms ease-out, transform 160ms ease-out; }
  @media (any-pointer: coarse) { .cn-btn::after { content: ''; position: absolute; inset: -5px 0; } }
  .cn-btn:active:not(:disabled) { transform: scale(.98); }
  .cn-btn:disabled { opacity: .48; cursor: default; }
  .cn-btn:focus-visible, .cn-host-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cn-btn-ghost { color: var(--text); background: transparent; border-color: var(--border); }
  .cn-btn-danger { border-color: transparent; background: var(--cn-danger-fill); color: var(--accent-fg); }
  @media (hover: hover) {
    .cn-btn:hover:not(:disabled) { background: var(--btn-fill-hover, color-mix(in srgb, var(--surface-2) 88%, var(--text))); }
    .cn-btn-ghost:hover:not(:disabled) { background: var(--hover-wash, var(--surface-2)); }
    .cn-btn-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--cn-danger-fill) 88%, black); }
  }

  .cn-inline-form { margin: 0 0 14px; padding: 16px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
  .cn-machine-form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: end; }
  .cn-machine-form > .cn-btn { margin-bottom: 2px; }
  .cn-share-grid { display: grid; grid-template-columns: 1fr; gap: 13px; }
  .cn-command-input { min-height: 76px; resize: vertical; padding-top: 11px; padding-bottom: 9px; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .cn-form-footer { display: flex; align-items: center; justify-content: space-between; gap: 18px; margin-top: 13px; }
  .cn-share-warning { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.4; }
  .cn-agent-choice { display: flex; align-items: flex-start; gap: 9px; margin-top: 13px; font-size: 13px; line-height: 1.4; cursor: pointer; }
  .cn-agent-choice input, .cn-agent-toggle input { width: 16px; height: 16px; margin: 2px 0 0; accent-color: var(--cn-violet); flex: none; }
  .cn-agent-choice small { display: block; color: var(--muted); font-size: 12px; }
  .cn-mode { display: inline-flex; gap: 2px; margin: 0 0 14px; padding: 3px; border: 1px solid var(--border); border-radius: 10px; }
  .cn-mode button { min-height: 32px; padding: 0 12px; border: 0; border-radius: 7px; color: var(--muted); background: transparent; font: 650 12.5px var(--font); cursor: pointer; }
  .cn-mode button[aria-pressed="true"] { color: var(--text); background: var(--surface-2, rgba(127,127,127,.16)); }
  .cn-mode button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .cn-agent-toggle { min-height: 44px; display: inline-flex; align-items: center; gap: 8px; flex: none; padding: 0 13px; border: 1px solid var(--border); border-radius: 11px; color: var(--muted); font: 650 12.5px var(--font); white-space: nowrap; cursor: pointer; transition: background 160ms ease-out, color 160ms ease-out; }
  @media (hover: hover) {
    .cn-agent-toggle:hover { background: var(--hover-wash, var(--surface-2)); }
  }
  .cn-agent-toggle.is-on { color: var(--text); background: var(--sel-fill, var(--surface-2)); }
  .cn-agent-toggle:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cn-agent-toggle input { margin: 0; }
  .cn-agent-toggle input:focus-visible { outline: none; }

  .cn-message { margin: 0 0 16px; padding: 12px 14px; border-radius: 12px; font-size: 13px; line-height: 1.45; }
  .cn-error { color: var(--cn-error-text); background: color-mix(in srgb, var(--danger) 12%, var(--surface)); border: 1px solid color-mix(in srgb, var(--danger) 34%, var(--border)); }
  .cn-notice { background: var(--surface); border: 1px solid var(--border); }
  .cn-notice strong { display: block; margin-bottom: 2px; }
  .cn-shell > [aria-live] > .cn-message:first-child { margin-top: 12px; }
  .cn-loading { padding: 50px 0; color: var(--muted); font-size: 13px; text-align: center; }

  .cn-host { border-bottom: 1px solid var(--border); }
  .cn-host-summary, .cn-outbound { position: relative; min-height: 72px; display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: center; column-gap: 12px; row-gap: 8px; padding: 14px 0; }
  .cn-outbound { border-bottom: 1px solid var(--border); }
  .cn-host-toggle { position: absolute; z-index: 0; inset: 0; width: 100%; height: 100%; border: 0; border-radius: 0; background: transparent; cursor: pointer; }
  @media (hover: hover) {
    .cn-host-toggle:hover:not(:disabled) { background: color-mix(in srgb, var(--surface-2) 48%, transparent); }
  }
  .cn-host-toggle:disabled { cursor: default; }
  .cn-host-symbol { position: relative; z-index: 1; pointer-events: none; grid-column: 1; grid-row: 1; width: 24px; display: grid; place-items: center; color: var(--muted); }
  .cn-host-status { position: relative; z-index: 1; pointer-events: none; display: flex; align-items: center; gap: 8px; }
  .cn-host-body, .cn-outbound-copy { position: relative; z-index: 1; grid-column: 2; grid-row: 1; min-width: 0; }
  .cn-host-body { pointer-events: none; }
  .cn-host-top { display: flex; align-items: center; min-width: 0; gap: 8px; }
  .cn-name-edit { pointer-events: auto; flex: none; width: 44px; height: 44px; min-height: 44px; padding: 0; margin: -10px 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); }
  @media (hover: hover) {
    .cn-btn.cn-name-edit:hover:not(:disabled) { background: transparent; color: var(--text); }
  }
  .cn-host-name { display: block; min-width: 0; max-width: min(100%, 44ch); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); font-size: 14px; font-weight: 650; }
  .cn-outbound-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); font-size: 14px; font-weight: 650; }
  .cn-host-meta, .cn-outbound-meta { display: block; margin-top: 4px; color: var(--muted); font-size: 12px; }
  .cn-pill { display: inline-flex; align-items: center; gap: 5px; padding: 0; color: var(--muted); font-size: 12px; font-weight: 680; }
  .cn-pill-dot { position: relative; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .cn-pill.on { color: var(--cn-ok-text); }
  .cn-pill.wait { color: var(--cn-warn-text); }
  .cn-pill.busy { color: var(--cn-violet-text); }
  .cn-toggle-mark { position: relative; z-index: 1; pointer-events: none; flex: none; width: 28px; height: 28px; display: grid; place-items: center; color: var(--muted); transition: transform 160ms ease-out; }
  .cn-toggle-mark.is-open { transform: rotate(180deg); }

  .cn-host-details[hidden] { display: none; }
  .cn-host-details { padding: 0 0 16px 36px; }
  .cn-activity-empty { margin: 0; padding: 12px 0; color: var(--muted); font-size: 12px; }
  .cn-outbound-actions { grid-column: 2 / -1; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .cn-outbound-actions .cn-inline-confirm { flex: 1; min-width: 0; flex-wrap: wrap; }
  .cn-outbound .cn-host-top { justify-content: space-between; flex-wrap: wrap; }
  .cn-disconnect, .cn-command, .cn-update, .cn-finished { min-width: 0; margin: 0; padding: 12px 0; }
  .cn-disconnect-title, .cn-command-title { margin: 0 0 4px; font-size: 13px; font-weight: 680; }
  .cn-disconnect-copy, .cn-command-meta { margin: 0 0 10px; color: var(--muted); font-size: 12px; line-height: 1.45; }
  .cn-disconnect-actions { display: flex; align-items: center; justify-content: flex-start; gap: 8px; }
  .cn-disconnect-alt, .cn-update-manual { margin-top: 12px; }
  .cn-update-manual:first-child { margin-top: 0; }
  .cn-inline-confirm { display: flex; align-items: center; gap: 8px; }
  .cn-update-result { margin: 10px 0 0; }
  .cn-update-result.is-waiting { color: var(--cn-warn-text); }
  .cn-update-result.is-error { color: var(--cn-error-text); }
  .cn-disconnect-alt-title, .cn-update-manual-title { margin: 0 0 9px; font-size: 12px; font-weight: 680; }
  .cn-disconnect-alt-copy { margin: 0 0 9px; color: var(--muted); font-size: 12px; line-height: 1.45; }
  .cn-command-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .cn-command-copy { min-width: 0; }
  .cn-command-label { display: block; margin: 0 0 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); font: 600 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .cn-tail { max-height: 196px; overflow: auto; margin: 11px 0 0; padding: 9px 11px; border: 1px solid var(--border); border-radius: 9px; color: color-mix(in srgb, var(--text) 86%, var(--muted)); background: var(--bg); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  .cn-finished-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  .cn-finished-head .cn-command-title { margin: 0; }
  /* Finished commands are pick-one chips, not text buttons: they keep their 44px height (overflow clips the touch band). */
  .cn-recent-list { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
  .cn-recent-list .cn-btn { min-height: 44px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .cn-recent-list .cn-btn.is-selected { border-color: transparent; color: var(--text); background: var(--sel-fill, var(--surface-2)); font-weight: 700; }
  .cn-finished .cn-tail { max-height: 320px; }
  .cn-page-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; }
  .cn-page-actions span { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

  .cn-pairing { margin: 0 0 14px; padding: 15px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); }
  .cn-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .cn-card-title { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 680; }
  .cn-step { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 9px; margin-top: 12px; }
  .cn-step-n { width: 22px; height: 22px; display: grid; place-items: center; border-radius: 50%; color: var(--text); background: var(--surface-2, var(--surface)); font-size: 12px; font-weight: 720; }
  .cn-step-t { margin: 2px 0 7px; font-size: 12.5px; line-height: 1.45; }
  .cn-step .cn-mode { margin-bottom: 8px; }
  .cn-code-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: start; }
  .cn-code { min-width: 0; max-height: 100px; overflow: auto; padding: 10px 11px; border-radius: 9px; background: var(--bg); border: 1px solid var(--border); color: var(--text); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; cursor: text; user-select: all; -webkit-user-select: all; }
  .cn-hint { margin-top: 6px; color: var(--muted); font-size: 12px; line-height: 1.4; }
  .cn-pair-refresh { margin-left: 5px; padding: 2px 4px; border: 0; border-radius: 4px; background: transparent; color: var(--text); font: inherit; font-weight: 680; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
  .cn-pair-refresh:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cn-copybtn { min-width: 120px; }
  .cn-copybtn.is-copied { color: var(--cn-ok-text); border-color: color-mix(in srgb, var(--cn-mint) 35%, var(--border)); background: color-mix(in srgb, var(--cn-mint) 9%, var(--surface)); }

  .cn-browser-warning { max-width: 67ch; margin: 12px 0; color: var(--text); font-size: 12.5px; line-height: 1.5; }
  .cn-browser-note { margin: 9px 0 15px; color: var(--muted); font-size: 12px; line-height: 1.45; }
  .cn-browser-create { margin-top: 13px; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 10px; }
  .cn-browser-create > .cn-btn { margin-bottom: 2px; }
  .cn-browser-action-error { margin: 12px 0; color: var(--cn-error-text); font-size: 12px; line-height: 1.45; }
  .cn-browser-row { min-height: 72px; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--border); }
  .cn-browser-person { min-width: 0; }
  .cn-browser-person .cn-outbound-name { display: block; }
  .cn-browser-stop-warning { display: block; max-width: 46ch; margin-top: 5px; color: var(--cn-warn-text); font-size: 12px; line-height: 1.4; }
  .cn-browser-row-action { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
  .cn-browser-retry { flex: none; }
  .cn-shared-with-me .cn-browser-person { overflow-wrap: anywhere; }
  .cn-shared-with-me .cn-btn { flex: none; }

  .cn-rename { pointer-events: auto; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; width: 100%; }
  .cn-rename .cn-input { height: 40px; flex: 1; min-width: 0; }
  .cn-rename-actions { display: flex; gap: 8px; flex: none; }
  .cn-rename-error { flex-basis: 100%; margin: 0; color: var(--cn-error-text); font-size: 12px; line-height: 1.35; }

  @media (prefers-reduced-motion: reduce) { .cn-btn, .cn-toggle-mark, .cn-agent-toggle { transition: none; } }
  @media (max-width: 560px) {
    .cn-head-inner { padding-left: 12px; padding-right: 12px; }
    .cn-shell { width: calc(100% - 24px); }
    .cn-section { padding-top: 26px; margin-top: 28px; }
    .cn-section-first { padding-top: 0; margin-top: 0; }
    .cn-secttitle { font-size: 14px; }
    .cn-machine-form { grid-template-columns: 1fr; }
    .cn-machine-form > .cn-btn { justify-self: end; margin-bottom: 0; }
    .cn-form-footer { align-items: flex-end; flex-direction: column; gap: 10px; }
    .cn-host-summary, .cn-outbound { column-gap: 10px; }
    .cn-host-details { padding-left: 0; }
    .cn-host-status { gap: 4px; }
    .cn-toggle-mark { width: 20px; }
    .cn-command-row { align-items: flex-start; flex-direction: column; }
    .cn-disconnect-actions { flex-wrap: wrap; }
    .cn-rename .cn-input { flex-basis: 100%; }
    .cn-rename-actions { width: 100%; justify-content: flex-end; }
    .cn-code-row { grid-template-columns: 1fr; }
    .cn-code-row .cn-btn { justify-self: end; }
    .cn-browser-create { grid-template-columns: 1fr; }
    .cn-browser-create > .cn-btn { justify-self: end; margin-bottom: 0; }
    .cn-browser-row { align-items: flex-start; flex-direction: column; }
    .cn-browser-row-action { flex-wrap: wrap; justify-content: flex-start; }
  }
`

function BrandMark({ appId }) {
  return <img className="cn-mark" src={`/api/apps/${appId}/icon?size=128`} alt="" />
}

function relTime(timestamp) {
  if (!timestamp) return null
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - timestamp))
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

// A Möbius that gives pairing commands no end sends no `expires_at`.
function pairingLimit(expiresAt) {
  if (!expiresAt) return 'with no time limit, until the machine pairs or you remove it'
  return `until ${new Date(expiresAt * 1000).toLocaleString(undefined, {
    day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
  })}`
}

function PairingPanel({ pairing, onDone, onReplace, stale }) {
  // The machine being paired is often not the one showing this page, so the
  // browser's own platform never picks for the owner.
  const [windows, setWindows] = useState(false)
  const command = windows ? pairing.windows_install_command : pairing.install_command
  return <section className="cn-pairing" aria-labelledby="cn-pair-title">
    <div className="cn-card-head">
      <h2 className="cn-card-title" id="cn-pair-title">
        Pair <span>{pairing.name}</span>
      </h2>
      <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={onDone}>Done</button>
    </div>
    <div className="cn-step">
      <span className="cn-step-n">1</span>
      <div>
        <p className="cn-step-t">Run this command {windows ? 'in PowerShell ' : ''}on the machine. It only needs Python 3.</p>
        {pairing.windows_install_command ? <div className="cn-mode" role="group" aria-label="Machine type">
          <button type="button" aria-pressed={!windows} onClick={() => setWindows(false)}>Mac or Linux</button>
          <button type="button" aria-pressed={windows} onClick={() => setWindows(true)}>Windows</button>
        </div> : null}
        {/* Keyed so "Copied" never carries over to a command that wasn't. */}
        <CopyCommand key={command} command={command}/>
        <div className="cn-hint">
          {windows ? 'Runs in the background and starts again when you sign in to Windows.' : 'Installs a background service that reconnects after reboot.'} You can send it to someone: it works once, {pairingLimit(pairing.expires_at)}. Shared it by mistake? <button className="cn-pair-refresh" onClick={onReplace} disabled={stale}>Make a new command</button> and the old one stops working.
        </div>
      </div>
    </div>
    <div className="cn-step">
      <span className="cn-step-n">2</span>
      <p className="cn-step-t">Leave this page open. This panel closes as soon as the machine is online.</p>
    </div>
  </section>
}

function DisconnectPanel({
  host, busy, stale, confirmingRemove, onPair, onRemoveOpen, onRemoveCancel, onRemove,
}) {
  const presentation = disconnectPresentation(host)
  const action = busy
    ? (host.online ? 'Disconnecting…' : 'Removing…')
    : presentation.actionLabel

  return <div className="cn-disconnect">
    {!host.online ? <>
      <p className="cn-disconnect-title">{presentation.title}</p>
      <p className="cn-disconnect-copy">{presentation.description}</p>
    </> : null}
    <div className="cn-disconnect-actions">
      {!host.paired ? <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={onPair} disabled={busy || stale}>
        Pair machine
      </button> : null}
      <InlineActionConfirm
        open={confirmingRemove}
        triggerLabel={action}
        confirmLabel={host.online ? 'Confirm disconnect' : 'Confirm remove'}
        confirmingLabel={host.online ? 'Disconnecting…' : 'Removing…'}
        onOpen={onRemoveOpen}
        onCancel={onRemoveCancel}
        onConfirm={onRemove}
        disabled={busy || stale}
        confirming={busy}
      />
    </div>
    {host.paired ? <div className="cn-disconnect-alt">
      <p className="cn-disconnect-alt-title">{host.online ? 'Disconnect manually' : presentation.commandTitle}</p>
      {!host.online ? <p className="cn-disconnect-alt-copy">{presentation.commandDescription}</p> : null}
      <CopyCommand command={host.disconnect_command || DISCONNECT_COMMAND}/>
    </div> : null}
  </div>
}

function ReceivedOffers({ offers, pending, stale, onAccept, onDecline }) {
  if (!offers.length) return null
  return <section className="cn-section cn-section-first" aria-labelledby="cn-offers-title">
    <div className="cn-section-head">
      <div className="cn-section-heading">
        <h2 className="cn-secttitle" id="cn-offers-title">Access offered to you</h2>
        <span className="cn-count">{offers.length}</span>
      </div>
    </div>
    <div className="cn-list">
      {offers.map(offer => {
        const accepting = pending.includes(`accept:${offer.id}`)
        // Accepting and declining one offer are exclusive answers.
        const answering = accepting || pending.includes(`decline:${offer.id}`)
        const expired = offer.status === 'expired'
        return <article className="cn-outbound" key={offer.id}>
          <div className="cn-host-symbol" aria-hidden="true"><Desktop size={20}/></div>
          <div className="cn-outbound-copy">
            <div className="cn-host-top">
              <span className="cn-outbound-name">@{offer.from_handle}’s Möbius</span>
              <span className={`cn-pill ${expired ? '' : 'busy'}`}><span className="cn-pill-dot" aria-hidden="true"/>{expired ? 'Expired' : 'New offer'}</span>
            </div>
            <span className="cn-outbound-meta">
              {expired ? 'This offer expired. Ask them to send a new one.'
                : `@${offer.from_handle} offered you control of their Möbius${offer.agent ? ', with full access' : ''}. Accepting adds it to Machines you control.`}
            </span>
          </div>
          <div className="cn-outbound-actions">
            {expired ? null : <button className="cn-btn cn-btn-sm" onClick={() => onAccept(offer)} disabled={stale || answering}>
              {accepting ? 'Connecting…' : 'Accept'}
            </button>}
            <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={() => onDecline(offer)} disabled={stale || answering}>
              {expired ? 'Remove' : 'Decline'}
            </button>
          </div>
        </article>
      })}
    </div>
  </section>
}

// Whether a grant may go out from `via` ('handle' or 'command'). Each submit
// button and its handler use this one rule, so a grant is sent only as the
// form shows it: from the mode on screen, with every list it reads loaded,
// nothing else in flight, and full access only while its option is offered.
// A full-access choice the platform stops offering blocks the grant rather
// than being sent hidden or dropped; the owner unchecks it to go without.
function grantReady({
  via, byHandle, connectionsShown, stale, offersPaused, pending = [], handle = '', label = '', command = '', agent, agentSupported,
}) {
  if (via !== (byHandle ? 'handle' : 'command')) return false
  if (!connectionsShown || stale) return false
  if (pending.includes('send-offer') || pending.includes('grant-access')) return false
  if (agent && !agentSupported) return false
  if (via === 'handle') return !offersPaused && /^@?[a-z0-9_]{3,30}$/i.test(handle.trim())
  return Boolean(label.trim() && command.trim())
}

function OutboundAccess({
  connections, connectionsShown = true, open, label, command, agent, agentSupported, pending, confirmingId, stale, revokeNotice,
  onOpen, onCancel, onLabel, onCommand, onAgent, onGrant, onConfirm, onKeep, onRevoke, onToggleAgent, onReconnect, reconnectSupported = true,
  handleSupported = false, mode = 'command', handle = '', sentOffers = [], offersPaused = false, offersSettling = false, settlingWithdrawIds = [],
  onMode, onHandle, onSendOffer, onWithdrawOffer,
}) {
  const byHandle = handleSupported && mode === 'handle'
  // A grant's answer closes and clears the form, so while either grant is out
  // the draft it was sent from can't change, be cancelled, or switch modes.
  const sending = pending.includes('send-offer')
  const connecting = pending.includes('grant-access')
  const submitting = sending || connecting
  // Sending reads both lists, so either not freshly loaded pauses it. A
  // withdraw only cancels one listed offer, so only the offer list pauses it;
  // the machines list loading, stale or failed never hides or blocks offers.
  // Nor does an offer answer the list hasn't shown yet; only sending waits.
  const ready = grantReady({
    via: byHandle ? 'handle' : 'command', byHandle, connectionsShown, stale, offersPaused: offersPaused || offersSettling, pending, handle, label, command, agent, agentSupported,
  })
  // Full access chosen but no longer offered stays visible so it can be unchecked.
  const agentWithdrawn = agent && !agentSupported
  // Granting needs the machines list it adds to.
  const grantBlocked = stale || !connectionsShown
  return <section className="cn-section" aria-labelledby="cn-access-title">
    <div className="cn-section-head">
      <div className="cn-section-heading">
        <h2 className="cn-secttitle" id="cn-access-title">Can control this Möbius</h2>
        {connectionsShown ? <span className="cn-count">{connections.length}</span> : null}
      </div>
      <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={open ? onCancel : onOpen} disabled={open ? submitting : grantBlocked}>
        {open ? 'Cancel' : <><Plus size={16}/>Grant access</>}
      </button>
    </div>

    {open ? <div className="cn-inline-form cn-access-form">
      {handleSupported ? <div className="cn-mode" role="group" aria-label="How to grant access">
        <button type="button" aria-pressed={byHandle} onClick={() => onMode('handle')} disabled={submitting}>By @handle</button>
        <button type="button" aria-pressed={!byHandle} onClick={() => onMode('command')} disabled={submitting}>Paste command</button>
      </div> : null}
      {byHandle ? <div className="cn-share-grid">
        <label className="cn-field">
          <span className="cn-label">Their Möbius @handle</span>
          <input
            className="cn-input"
            value={handle}
            maxLength={31}
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="@alex"
            disabled={submitting}
            onChange={event => onHandle(event.target.value)}
          />
        </label>
      </div> : <div className="cn-share-grid">
        <label className="cn-field">
          <span className="cn-label">Name</span>
          <input
            className="cn-input"
            value={label}
            maxLength={80}
            autoFocus
            placeholder="Alex’s Möbius"
            disabled={submitting}
            onChange={event => onLabel(event.target.value)}
          />
        </label>
        <label className="cn-field">
          <span className="cn-label">Connect command</span>
          <textarea
            className="cn-input cn-command-input"
            value={command}
            rows={1}
            spellCheck={false}
            placeholder="Paste their curl … | sh command"
            disabled={submitting}
            onChange={event => onCommand(event.target.value)}
          />
        </label>
      </div>}
      {agentSupported || agent ? <label className="cn-agent-choice">
        <input type="checkbox" checked={agent} disabled={submitting} onChange={event => onAgent(event.target.checked && agentSupported)}/>
        <span>Full access
          <small>It can also use this Möbius the way your chats’ agent does, with owner-level authority.</small>
        </span>
      </label> : null}
      {agentWithdrawn ? <p className="cn-browser-note" role="status">This Möbius isn’t offering full access right now, so this grant is paused. Uncheck Full access to grant without it, or wait until it’s offered again.</p> : null}
      {byHandle ? <div className="cn-form-footer">
        <p className="cn-share-warning">They get full command access once they accept, until you revoke it.</p>
        <button className="cn-btn" onClick={onSendOffer} disabled={!ready}>
          {sending ? 'Sending…' : 'Send offer'}
        </button>
      </div> : <div className="cn-form-footer">
        <p className="cn-share-warning">Full command access until you revoke it.</p>
        <button className="cn-btn" onClick={onGrant} disabled={!ready}>
          {connecting ? 'Connecting…' : 'Grant access'}
        </button>
      </div>}
    </div> : null}

    {revokeNotice ? <p className="cn-browser-note" role="status">{revokeNotice}</p> : null}
    {connectionsShown ? null : <p className="cn-browser-note" role="status">The machines that can control this Möbius haven’t loaded, so Revoke access isn’t available here yet.</p>}
    {sentOffers.length && offersPaused ? <p className="cn-browser-note" role="status">Showing the last offers that loaded. Offer changes are paused until they refresh.</p> : null}
    {sentOffers.length ? <div className="cn-list" aria-label="Access offers waiting to be accepted">
      {sentOffers.map(offer => {
        const expired = offer.status === 'expired'
        // The platform records delivered_to only once their Möbius confirmed
        // receiving it; until then it may or may not have arrived.
        const unconfirmed = !expired && !offer.delivered_to
        return <article className="cn-outbound" key={offer.id}>
          <div className="cn-host-symbol" aria-hidden="true"><Desktop size={20}/></div>
          <div className="cn-outbound-copy">
            <div className="cn-host-top">
              <span className="cn-outbound-name">@{offer.handle}</span>
              <span className={`cn-pill ${expired ? '' : 'wait'}`}><span className="cn-pill-dot" aria-hidden="true"/>{expired ? 'Offer expired' : unconfirmed ? 'Not confirmed' : 'Offer sent'}</span>
            </div>
            <span className="cn-outbound-meta">
              {expired ? 'It expired without being accepted. Withdraw it and send a new one.'
                : unconfirmed ? `Their Möbius hasn’t confirmed receiving this offer. It may still arrive; withdraw it to stop it being accepted${offer.agent ? ' · Full access' : ''}.`
                  : `Waiting for @${offer.handle} to accept in their Connect${offer.agent ? ' · Full access' : ''}.`}
            </span>
          </div>
          <div className="cn-outbound-actions">
            <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={() => onWithdrawOffer(offer)} disabled={offersPaused || settlingWithdrawIds.includes(offer.id) || pending.includes(`withdraw:${offer.id}`)}>
              {pending.includes(`withdraw:${offer.id}`) ? 'Withdrawing…' : 'Withdraw'}
            </button>
          </div>
        </article>
      })}
    </div> : null}
    {connections.length ? <div className="cn-list" aria-label="Machines that can control this Möbius">
      {connections.map(connection => {
        const confirming = confirmingId === connection.id
        const revoking = pending.includes(`revoke:${connection.id}`)
        const stopped = !connection.online && (connection.status === 'ended' || connection.status === 'error')
        const reconnecting = pending.includes(`reconnect:${connection.id}`)
        const [status, statusClass] = connection.online ? ['Service running', 'on']
          : OUTBOUND_STATUS.get(connection.status) || ['Needs attention', 'wait']
        return <article className={`cn-outbound${confirming ? ' is-confirming' : ''}`} key={connection.id}>
          <div className="cn-host-symbol" aria-hidden="true">
            <Desktop size={20}/>
          </div>
          <div className="cn-outbound-copy">
            <div className="cn-host-top">
              <span className="cn-outbound-name">{connection.label}</span>
              <span className={`cn-pill ${statusClass}`}><span className="cn-pill-dot" aria-hidden="true"/>{status}</span>
            </div>
            <span className="cn-outbound-meta">{connection.target}</span>
            {stopped ? <span className="cn-outbound-meta">
              {connection.status === 'ended' ? 'The connection was closed.' : 'The connection stopped unexpectedly.'} {reconnectSupported ? 'Reconnect to restore access, or remove it.' : 'Remove it and grant access again.'}
            </span> : null}
          </div>
          <div className="cn-outbound-actions">
            {agentSupported && connection.status === 'active' ? <label
              className={`cn-agent-toggle${connection.agent ? ' is-on' : ''}`}
              title="Also lets it use this Möbius the way your chats’ agent does. This is owner-level authority."
            >
              <input
                type="checkbox"
                checked={connection.agent}
                disabled={stale || pending.includes(`agent:${connection.id}`)}
                onChange={event => onToggleAgent(connection, event.target.checked)}
              />Full access
            </label> : null}
            {stopped && reconnectSupported && !confirming ? <button
              className="cn-btn cn-btn-ghost cn-btn-sm"
              onClick={() => onReconnect(connection)}
              disabled={stale || reconnecting || revoking}
            >{reconnecting ? 'Reconnecting…' : 'Reconnect'}</button> : null}
            <InlineActionConfirm
              open={confirming}
              triggerLabel={connection.online ? 'Revoke access' : 'Remove access'}
              confirmLabel={connection.online ? 'Confirm revoke' : 'Confirm remove'}
              confirmingLabel={connection.online ? 'Revoking…' : 'Removing…'}
              onOpen={() => onConfirm(connection.id)}
              onCancel={onKeep}
              onConfirm={() => onRevoke(connection)}
              disabled={stale || reconnecting}
              confirming={revoking}
            />
          </div>
        </article>
      })}
    </div> : sentOffers.length || !connectionsShown ? null : <div className="cn-empty-row">No machines have access.</div>}
  </section>
}

function CommandPanel({ host, command, tail, confirming, stopping, stale, onConfirm, onKeep, onStop }) {
  const stoppingNow = command.state === 'canceling' || stopping
  // A Möbius from before parallel commands may report a command without its id.
  const canStop = Boolean(command.id)
  const started = command.started_at ? `Started ${relTime(command.started_at)}` : 'Starting on the machine'
  const limit = command.timeout ? ` · ${formatLimit(command.timeout)} limit` : ''

  return <div className="cn-command">
    <div className="cn-command-row">
      <div className="cn-command-copy">
        <p className="cn-command-title">{stoppingNow ? 'Stopping command…' : 'Command in progress'}</p>
        {command.label ? <code className="cn-command-label" title={command.label}>{command.label}</code> : null}
        <p className="cn-command-meta">
          {canStop ? `${started}${limit}` : 'Connect is waiting for the command details before it can offer a stop action.'}
        </p>
      </div>
      {canStop ? <InlineActionConfirm
        open={confirming}
        triggerLabel="Stop command"
        confirmLabel="Stop command and its processes"
        confirmingLabel="Stopping…"
        onOpen={onConfirm}
        onCancel={onKeep}
        onConfirm={onStop}
        disabled={stale}
        confirming={stoppingNow}
      /> : null}
    </div>
    {tail ? <pre className="cn-tail" aria-label="Latest output">{tail}</pre> : null}
  </div>
}

function FinishedOutput({ host, commands, headers }) {
  const [selectedCommand, setSelectedCommand] = useState(commands[0])
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(0)
  const [previous, setPrevious] = useState([])
  const [page, setPage] = useState(null)
  const [loading, setLoading] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [retry, setRetry] = useState(0)
  const command = commands.find(item => item.id === selectedCommand.id) || selectedCommand

  useEffect(() => {
    if (!open) return undefined
    let canceled = false
    setLoading(true)
    setLoadError(null)
    setPage(null)
    setUnavailable(false)
    const read = async () => {
      try {
        const response = await fetch(outputPath(host, command, cursor), { headers: headers() })
        if (canceled) return
        if (response.status === 404) {
          setUnavailable(true)
          return
        }
        if (!response.ok) throw new Error(await responseError(response, 'Couldn’t load this output page.'))
        const loaded = outputPage(await response.json(), cursor)
        if (!canceled) setPage(loaded)
      } catch (cause) {
        if (!canceled) setLoadError(cause.message || 'Couldn’t load this output page.')
      } finally {
        if (!canceled) setLoading(false)
      }
    }
    read()
    return () => { canceled = true }
  }, [open, cursor, host.id, command.id, headers, retry])

  const result = command.result || {}
  const preview = page?.preview || [result.stdout, result.stderr].filter(Boolean).join('\n')
  const next = () => {
    if (!page?.hasMore) return
    setPrevious(current => [...current.slice(-99), cursor])
    setCursor(page.next)
  }
  const back = () => {
    if (!previous.length) return
    setCursor(previous[previous.length - 1])
    setPrevious(current => current.slice(0, -1))
  }

  return <div className="cn-finished">
    <div className="cn-finished-head">
      <p className="cn-command-title">Recent command output</p>
      <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={() => setOpen(value => !value)}
        aria-expanded={open}>{open ? 'Hide output' : 'View output'}</button>
    </div>
    {open && commands.length > 1 ? <div className="cn-recent-list" aria-label="Finished commands">
      {commands.map((item, index) => <button key={item.id}
        className={`cn-btn cn-btn-ghost cn-btn-sm${item.id === command.id ? ' is-selected' : ''}`}
        aria-pressed={item.id === command.id}
        onClick={() => {
          setSelectedCommand(item)
          setCursor(0)
          setPrevious([])
        }}
      >{item.label || `Command ${index + 1}`}</button>)}
    </div> : null}
    {command.label ? <code className="cn-command-label" title={command.label}>{command.label}</code> : null}
    <p className="cn-command-meta">
      {command.finished_at ? `Finished ${relTime(command.finished_at)}` : 'Finished'}
      {(command.outcome || result.outcome) ? ` · ${command.outcome || result.outcome}` : null}
      {Number.isInteger(command.exit_code ?? result.exit_code) ? ` · exit ${command.exit_code ?? result.exit_code}` : null}
    </p>
    {open ? <div aria-live="polite">
      {loading ? <p className="cn-hint">Loading output page…</p> : null}
      {loadError ? <div role="alert">
        <p className="cn-update-result is-error">{loadError}</p>
        <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={() => setRetry(value => value + 1)}>Retry page</button>
      </div> : null}
      {unavailable ? <>
        <p className="cn-hint">The retained output is unavailable for this older command.
          {preview ? ' The text below is only a result preview, not the full output.' : ''}</p>
        {preview ? <pre className="cn-tail" aria-label="Result preview only">{preview}</pre> : null}
      </> : null}
      {page ? <>
        {page.text ? <pre className="cn-tail" aria-label="Retained command output page">{page.text}</pre>
          : preview && !page.complete && !page.hasMore ? <>
            <p className="cn-hint">Only a result preview is available here; this is not the full output.</p>
            <pre className="cn-tail" aria-label="Result preview only">{preview}</pre>
          </> : <p className="cn-hint">No output on this page.</p>}
        {!page.complete && !page.hasMore ? <p className="cn-hint">The retained output may be incomplete.</p> : null}
        <div className="cn-page-actions">
          <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={back} disabled={!previous.length}>Previous page</button>
          <span>Output page</span>
          <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={next} disabled={!page.hasMore}>Next page</button>
        </div>
      </> : null}
    </div> : null}
  </div>
}

function formatLimit(seconds) {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`
  if (seconds >= 600 && seconds % 60 === 0) return `${seconds / 60}m`
  return `${seconds}s`
}

function UpdatePanel({ host, confirming, updating, result, onUpdate, onConfirm, onCancel, stale }) {
  if (host.runner_managed === 'mobius') {
    return <div className="cn-update">
      <p className="cn-update-result" role="status">
        {host.name} is another Möbius. It installs the current runner the next time it restarts.
      </p>
    </div>
  }
  if (!host.update_command && !result) return null
  const currentResult = result?.hostId === host.id ? result : null
  const updated = !host.runner_update_available
  const feedback = runnerUpdateFeedback(host, currentResult, stale)
  if (!updating && feedback?.tone === 'success') return null
  const retry = feedback?.retry
  return <div className="cn-update">
    {host.update_command && !updated && !host.busy && !updating && host.online ? <InlineActionConfirm
      open={confirming}
      triggerLabel={retry ? 'Try update again' : 'Update runner'}
      confirmLabel="Confirm update"
      confirmingLabel="Updating…"
      onOpen={onUpdate}
      onCancel={onCancel}
      onConfirm={onConfirm}
      disabled={stale || updating}
      confirming={updating}
      triggerClass="cn-btn cn-btn-sm"
      tone="primary"
    /> : null}
    {host.update_command ? <div className="cn-update-manual">
      <p className="cn-update-manual-title">Update manually</p>
      <CopyCommand command={host.update_command}/>
    </div> : null}
    {updating ? <p className="cn-update-result" role="status">Updating on {host.name}…</p> : null}
    {feedback && !updating ? <p
      className={`cn-update-result is-${feedback.tone}`}
      role="status"
    >{feedback.message}</p> : null}
  </div>
}

function MachineRow({
  host, expanded, deleting, removeConfirming, renaming, renameValue, renameError, saving,
  onExpand, onPair, onRemove, onRenameStart, onRenameChange, onRenameSave, onRenameCancel,
  tails, stopConfirmingId, pending, onStopConfirm, onStopKeep, onStop,
  onRemoveConfirm, onRemoveCancel,
  updateConfirming, updating, updateResult, onUpdate, onUpdateConfirm, onUpdateCancel, stale,
  headers,
}) {
  const status = statusOf(host)
  const commands = activeCommands(host)
  const meta = [
    platformLabel(host.platform),
    host.runner_update_available ? 'Update needed' : null,
    !host.online && host.paired && host.last_seen ? `Last seen ${relTime(host.last_seen)}` : null,
  ].filter(Boolean).join(' · ')

  return <article className="cn-host">
    <div className="cn-host-summary">
      <button
        className="cn-host-toggle"
        onClick={onExpand}
        disabled={renaming || saving}
        aria-expanded={expanded}
        aria-controls={`cn-details-${host.id}`}
        aria-label={`${expanded ? 'Hide' : 'Show'} details for ${host.name}`}
      />
      <div className="cn-host-symbol" aria-hidden="true"><Desktop size={20}/></div>
      <div className="cn-host-body">
        {renaming ? <div className="cn-rename">
          <input
            className="cn-input"
            value={renameValue}
            maxLength={80}
            autoFocus
            aria-label={`Rename ${host.name}`}
            aria-invalid={Boolean(renameError)}
            aria-describedby={renameError ? `rename-error-${host.id}` : undefined}
            onChange={event => onRenameChange(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                if (!saving && !stale) onRenameSave()
              } else if (event.key === 'Escape' && !saving) {
                onRenameCancel()
              }
            }}
          />
          <div className="cn-rename-actions">
            <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={onRenameCancel} disabled={saving}>
              Cancel
            </button>
            <button className="cn-btn cn-btn-sm" onClick={onRenameSave} disabled={saving || stale}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
          {renameError ? <p className="cn-rename-error" id={`rename-error-${host.id}`} role="alert">
            {renameError}
          </p> : null}
        </div> : <div className="cn-host-top">
          <span className="cn-host-name" title={host.name}>{host.name}</span>
          <button
            type="button"
            className="cn-btn cn-btn-ghost cn-name-edit"
            onClick={onRenameStart}
            aria-label={`Rename ${host.name}`}
            disabled={stale}
          ><Pencil size={15} aria-hidden="true"/></button>
        </div>}
        {meta ? <div className="cn-host-meta">{meta}</div> : null}
      </div>
      <div className="cn-host-status">
        <span className={`cn-pill ${status.cls}`} role="status">
          <span className="cn-pill-dot" aria-hidden="true"/>{status.label}
        </span>
        <span className={`cn-toggle-mark${expanded ? ' is-open' : ''}`} aria-hidden="true">
          <ChevronDown size={16}/>
        </span>
      </div>
    </div>
    <div className="cn-host-details" id={`cn-details-${host.id}`} hidden={!expanded}>
      {commands.map(command => <CommandPanel
        key={command.id}
        host={host}
        command={command}
        tail={tails[command.id]?.tail}
        confirming={stopConfirmingId === command.id}
        stopping={pending.includes(`stop:${command.id}`)}
        stale={stale}
        onConfirm={() => onStopConfirm(command)}
        onKeep={onStopKeep}
        onStop={() => onStop(command)}
      />)}
      {host.recent_commands?.length ? <FinishedOutput
        key={host.id}
        host={host}
        commands={host.recent_commands.slice(0, 20)}
        headers={headers}
      /> : !commands.length ? <p className="cn-activity-empty">No recent commands.</p> : null}
      {host.runner_update_available || updateResult?.hostId === host.id || updating ? <UpdatePanel
        host={host}
        confirming={updateConfirming}
        updating={updating}
        result={updateResult}
        stale={stale}
        onUpdate={onUpdate}
        onConfirm={onUpdateConfirm}
        onCancel={onUpdateCancel}
      /> : null}
      <DisconnectPanel
        host={host}
        busy={deleting}
        stale={stale || host.busy}
        confirmingRemove={removeConfirming}
        onPair={onPair}
        onRemoveOpen={onRemoveConfirm}
        onRemoveCancel={onRemoveCancel}
        onRemove={onRemove}
      />
    </div>
  </article>
}

export default function App({ appId, token }) {
  const [activeTab, setActiveTab] = useState('machines')
  const machinesTab = useRef(null)
  const sharedTab = useRef(null)
  const [newName, setNewName] = useState(DEFAULT_MACHINE_NAME)
  const [addingMachine, setAddingMachine] = useState(false)
  const [pairing, setPairing] = useState(null)
  const [expandedId, setExpandedId] = useState(null)
  // At most one confirmation is open, across both tabs: { kind, id }.
  const [confirmation, setConfirmation] = useState(null)
  const [renamingId, setRenamingId] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState(null)
  // The latest runner update result per machine: { [hostId]: result }.
  const [updateResults, setUpdateResults] = useState({})
  const setUpdateResult = (hostId, result) => setUpdateResults(current => ({ ...current, [hostId]: result }))
  // Latest output lines per running command: { [commandId]: { tail } }.
  const [tails, setTails] = useState({})
  const outputCursors = useRef({})
  const [accessLabel, setAccessLabel] = useState('')
  const [accessCommand, setAccessCommand] = useState('')
  const [sharingOpen, setSharingOpen] = useState(false)
  const [revokeNotice, setRevokeNotice] = useState(null)
  // A reconnect waiting to be checked against the refreshed outbound list.
  const [reconnectCheck, setReconnectCheck] = useState(null)
  const reconnectGeneration = useRef({})
  // Any next action, in any section, supersedes the last revoke's note.
  const clearRevokeNotice = useCallback(() => setRevokeNotice(null), [])
  const [accessAgent, setAccessAgent] = useState(false)
  const [grantMode, setGrantMode] = useState('handle')
  const [accessHandle, setAccessHandle] = useState('')
  const [reconnectSupported, setReconnectSupported] = useState(true)
  const readySignalled = useRef(false)
  const action = useAction({ onStart: clearRevokeNotice })
  const pending = key => action.pending.includes(key)

  const headers = useCallback((extra = {}) => ({
    Authorization: `Bearer ${token}`,
    ...extra,
  }), [token])

  // Each list polls only while its tab is showing.
  const onMachines = activeTab === 'machines'
  const hosts = usePolledList('/api/connect/hosts', 'hosts', 'Connect', headers, {
    poll: onMachines,
    // Follow pairing and busy machines closely so their results show promptly.
    interval: items => pairing || items.some(host => host.busy) ? 1500 : 5000,
  })
  const outbound = usePolledList('/api/connect/outbound', 'connections', 'Shared access', headers, { poll: onMachines })
  // Platforms without handle offers answer a bare 404; Connect then offers only
  // the pasted command. A first load that failed or hasn't landed yet keeps
  // the option, paused until the list loads.
  const offers = usePolledList('/api/connect/offers', 'received', 'Access offers', headers, { poll: onMachines })
  const offersSupported = offers.status !== 'unsupported'
  // The endpoint has two independent lists. A response with only `received`
  // is not an authoritative empty `sent` list (nor safe to render as one).
  const offersShapeValid = Array.isArray(offers.data?.received) && Array.isArray(offers.data?.sent)
  const offersReady = offers.status === 'ready' && offersShapeValid
  const lastValidOffers = useRef(null)
  if (offersShapeValid) lastValidOffers.current = offers.data
  const offersData = offersShapeValid ? offers.data : lastValidOffers.current
  const offersShown = (offers.status === 'ready' || offers.status === 'stale') && Boolean(offersData)
  const receivedOffers = offersShown ? (offersShapeValid ? offers.items : offersData.received) : []
  // An offer answer the offers list may not show yet. Sending or answering an
  // offer again waits for a read made after it, so nothing goes out twice;
  // withdrawing stays independent. See settleOffers.
  const [offersCheck, setOffersCheck] = useState(null)
  const [withdrawChecks, setWithdrawChecks] = useState({})
  const awaitingOfferRead = check => !offersReady || check.items === offers.items || check.data === offers.data
  const offersSettling = Boolean(offersCheck) && awaitingOfferRead(offersCheck)
  const settlingWithdrawIds = Object.keys(withdrawChecks).filter(id => awaitingOfferRead(withdrawChecks[id]))
  useEffect(() => {
    if (!offersReady) return
    setWithdrawChecks(current => {
      const live = Object.fromEntries(Object.entries(current).filter(([, check]) => check.items === offers.items || check.data === offers.data))
      return Object.keys(live).length === Object.keys(current).length ? current : live
    })
  }, [offers.items, offers.data, offersReady])
  const directory = useSharedDirectory(headers, { onAction: clearRevokeNotice })
  const machinesStale = hosts.status === 'stale'
  const outboundStale = outbound.status === 'stale'
  const outboundShown = outbound.status === 'ready' || outboundStale
  // Sent offers come from the offers list alone, so they show (and can be
  // withdrawn) whatever state the machines list is in.
  const sentOffers = offersShown ? offersData.sent : []

  const selectTab = tab => {
    if (tab === activeTab) return
    setActiveTab(tab)
    setConfirmation(null)
    if (tab === 'shared') directory.list.reload()
  }
  const onTabKeyDown = event => {
    let next
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') next = activeTab === 'machines' ? 'shared' : 'machines'
    else if (event.key === 'Home') next = 'machines'
    else if (event.key === 'End') next = 'shared'
    else return
    event.preventDefault()
    selectTab(next)
    ;(next === 'machines' ? machinesTab : sharedTab).current?.focus()
  }

  const notices = [hosts, outbound, ...(offersSupported ? [offers] : [])].filter(list => list.notice)
  const noticeTitles = notices.map(list => list.notice.title).join('\n')
  useEffect(() => {
    for (const title of noticeTitles.split('\n').filter(Boolean)) {
      window.mobius.signal('error', { message: title, source: 'load' })
    }
  }, [noticeTitles])

  const loaded = hosts.status !== 'loading' && outbound.status !== 'loading'
  useEffect(() => {
    if (!loaded || readySignalled.current) return
    readySignalled.current = true
    window.mobius.signal('app_ready', { item_count: hosts.items.length + outbound.items.length })
  }, [loaded, hosts.items, outbound.items])

  const runningKey = hosts.items
    .flatMap(host => activeCommands(host).map(command => `${host.id}/${command.id}`))
    .join(',')

  useEffect(() => {
    if (pairing && hosts.items.some(host => host.id === pairing.id && host.online)) {
      setPairing(null)
    }
  }, [hosts.items, pairing])

  useEffect(() => {
    if (confirmation?.kind === 'stop' && !hosts.items.some(host => (
      activeCommands(host).some(command => command.id === confirmation.id)
    ))) setConfirmation(null)
  }, [hosts.items, confirmation])

  // Follow each running command's output while it runs and Machines shows it.
  // Only a Möbius that reports a command list has the output route; older ones
  // show no tail. A hidden app or a stale list pauses polling but keeps each
  // read position.
  useEffect(() => {
    const running = hosts.items
      .filter(host => Array.isArray(host.active_commands))
      .flatMap(host => host.active_commands.map(command => ({ host, command })))
    const live = new Set(running.map(({ command }) => command.id))
    setTails(current => Object.fromEntries(
      Object.entries(current).filter(([id]) => live.has(id)),
    ))
    const cursors = outputCursors.current
    for (const id of Object.keys(cursors)) if (!live.has(id)) delete cursors[id]
    if (!running.length || !onMachines || machinesStale) return undefined
    let stopped = false
    let inFlight = false
    const poll = async () => {
      // A slow round must finish before the next starts, or two polls would
      // read the same cursor and append the same lines twice.
      if (inFlight || !appVisible()) return
      inFlight = true
      try {
        await pollOnce()
      } finally {
        inFlight = false
      }
    }
    const pollOnce = async () => {
      for (const { host, command } of running) {
        if (stopped) return
        const path = outputPath(host, command, cursors[command.id] ?? 0)
        try {
          const response = await fetch(path, { headers: headers() })
          if (!response.ok || stopped) continue
          const view = await response.json()
          if (stopped || !Array.isArray(view?.chunks)) continue
          cursors[command.id] = view.next
          if (view.chunks.length) {
            setTails(current => ({
              ...current,
              [command.id]: { tail: appendTail(current[command.id]?.tail, view.chunks) },
            }))
          }
        } catch {
          // The next poll retries; a missing tail never blocks the controls.
        }
      }
    }
    poll()
    const timer = setInterval(poll, 1500)
    // Catch up as soon as the app is shown again instead of on the next tick.
    const stopVisibility = onAppVisibilityChange(visible => { if (visible) poll() })
    return () => {
      stopped = true
      clearInterval(timer)
      stopVisibility()
    }
    // runningKey captures exactly which commands are live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningKey, headers, machinesStale, onMachines])

  const addMachine = () => action.run('add-machine', async () => {
    const response = await fetch('/api/connect/hosts', {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: newName.trim() || DEFAULT_MACHINE_NAME }),
    })
    if (!response.ok) throw await serverError(response)
    setPairing(await response.json())
    setNewName(DEFAULT_MACHINE_NAME)
    setAddingMachine(false)
    window.mobius.signal('item_created', { type: 'machine' })
    await hosts.reload()
  }, 'Couldn’t add this machine.')

  const showCommand = (id, replace = false) => action.run(`pairing:${id}`, async () => {
    const response = await fetch(`/api/connect/hosts/${id}/pairing`, replace
      ? { method: 'POST', headers: headers() }
      : { headers: headers() })
    if (!response.ok) throw await serverError(response)
    setPairing(await response.json())
  }, replace ? 'Couldn’t make a new pairing command.' : 'Couldn’t show the pairing command.')

  const removeMachine = host => action.run(`remove:${host.id}`, async () => {
    const force = host.paired && !host.online ? '?force=true' : ''
    const response = await fetch(`/api/connect/hosts/${host.id}${force}`, { method: 'DELETE', headers: headers() })
    if (!response.ok && response.status !== 404) throw await serverError(response)
    setPairing(current => current?.id === host.id ? null : current)
    hosts.update(items => items.filter(item => item.id !== host.id))
    setExpandedId(null)
    setConfirmation(null)
    window.mobius.signal('item_deleted')
    await hosts.reload()
  }, 'Couldn’t disconnect this machine.')

  const cancelRename = () => {
    setRenameError(null)
    setRenamingId(null)
  }

  const saveRename = host => {
    const name = renameValue.trim()
    if (!name) return setRenameError('Enter a machine name.')
    if (name === host.name) return cancelRename()
    setRenameError(null)
    // A rename failure shows in the row being edited, not in the page banner.
    return action.run(`rename:${host.id}`, async () => {
      try {
        const response = await fetch(`/api/connect/hosts/${host.id}`, {
          method: 'PATCH',
          headers: headers({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ name }),
        })
        if (!response.ok) throw await serverError(response)
        const updated = await response.json()
        hosts.update(items => items.map(item => item.id === host.id ? { ...item, name: updated.name || name } : item))
        setRenamingId(null)
      } catch (cause) {
        setRenameError(failureMessage(cause, 'Couldn’t rename this machine.'))
      }
    })
  }

  const stopCommand = (host, command) => action.run(`stop:${command.id}`, async () => {
    const response = await fetch(cancelCommandPath(host, command), { method: 'POST', headers: headers() })
    if (!response.ok && response.status !== 404) throw await serverError(response)
    setConfirmation(null)
    await hosts.reload()
  }, 'Couldn’t stop this command.')

  // An update reports its outcome in the machine's update panel, not the banner.
  const runRunnerUpdate = host => action.run(`update:${host.id}`, async () => {
    setConfirmation(null)
    setUpdateResult(host.id, null)
    try {
      const response = await fetch(`/api/connect/hosts/${host.id}/exec`, {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ cmd: host.update_command, timeout: 180 }),
      })
      if (!response.ok) {
        const failure = await responseErrorData(response, `Update request didn’t complete (HTTP ${response.status}).`)
        setUpdateResult(host.id, { hostId: host.id, code: failure.code, errorMessage: failure.detail })
        return
      }
      const result = await response.json()
      setUpdateResult(host.id, {
        hostId: host.id,
        exitCode: result.exit_code,
        outcome: result.outcome,
        stdout: result.stdout || '',
        stderr: result.stderr || '',
      })
      await hosts.reload()
    } catch (cause) {
      setUpdateResult(host.id, { hostId: host.id, errorKind: 'request', errorMessage: failureMessage(cause, 'Couldn’t update this runner.') })
    }
  })

  const closeSharing = () => {
    setSharingOpen(false)
    setAccessLabel('')
    setAccessCommand('')
    setAccessAgent(false)
    setAccessHandle('')
  }

  // The handlers check the same rule as the buttons, against this render's
  // draft, so nothing hidden or changed since it showed is ever sent.
  const grantDraft = {
    byHandle: offersSupported && grantMode === 'handle',
    connectionsShown: outboundShown,
    stale: outboundStale,
    offersPaused: !offersReady || offersSettling,
    pending: action.pending,
    handle: accessHandle,
    label: accessLabel,
    command: accessCommand,
    agent: accessAgent,
    agentSupported: outbound.data?.agent_access === true,
  }

  const grantOutboundAccess = () => grantReady({ ...grantDraft, via: 'command' }) && action.run('grant-access', async () => {
    const response = await fetch('/api/connect/outbound', {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ label: accessLabel.trim(), command: accessCommand.trim(), agent: accessAgent }),
    })
    if (!response.ok) throw await serverError(response)
    closeSharing()
    window.mobius.signal('item_created', { type: 'outbound_access' })
    outbound.reload()
  }, 'Couldn’t grant access.')

  const setOutboundAgent = (connection, agent) => action.run(`agent:${connection.id}`, async () => {
    const response = await fetch(`/api/connect/outbound/${connection.id}`, {
      method: 'PATCH',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ agent }),
    })
    if (!response.ok) throw await serverError(response)
    await outbound.reload()
  }, 'Couldn’t change full access.')

  // Say only what a list read after the reconnect shows. A list kept from an
  // older refresh, a superseded refresh whose newer one hasn't landed, or a
  // local change since can't prove what happened, so it stays unconfirmed.
  useEffect(() => {
    if (!reconnectCheck) return
    setReconnectCheck(null)
    const { label, before } = reconnectCheck
    // The list shows a read's own items only until a local change; a read
    // committed after the reconnect's refresh began has items other than `before`.
    const observed = outbound.status === 'ready'
      && outbound.items === outbound.data?.connections
      && outbound.items !== before.items
    const now = outbound.items.find(item => item.id === reconnectCheck.id)
    if (!observed) {
      setRevokeNotice(`Couldn’t confirm that ${label} reconnected. Its status shows here once the list refreshes.`)
    } else if (!now) {
      // Gone from the list says only that; it may have reconnected first.
      setRevokeNotice(`${label} is no longer listed here, so Connect can’t show whether it reconnected.`)
    } else if (!now.online && ['error', 'ended'].includes(now.status)) {
      setRevokeNotice(`${label} still shows as stopped. Its status updates here as the list refreshes; if it stays stopped, try Reconnect again or remove it.`)
    }
  }, [reconnectCheck, outbound.items, outbound.status])

  // The framework's bare answer for a route this Möbius doesn't have.
  const missingRoute = async response => {
    const refusal = await serverError(response)
    return response.status === 405 || (response.status === 404 && refusal.message === 'Not Found') ? null : refusal
  }

  // A lost or failed answer (no response, or a 5xx) leaves an offer's outcome
  // unknown. The polled list, refreshed in sequence, is then the only thing
  // shown; nothing is matched against it to guess what happened.
  const unknownOutcome = async (response, message) => {
    const reason = response ? (await serverError(response)).message : ''
    return new ServerError(reason ? `${message} Möbius said: ${reason}` : message)
  }

  // An offer action's own answer decides its result, at once; the lists
  // refresh on their own and never hold it. The local change (a no-op unless
  // given) drops older offer reads still out and marks the list as it stood,
  // so offersSettling holds until a read made after this answer lands.
  const settleOffers = (change = items => items, withdrawnId = null) => {
    const before = { data: offers.data }
    offers.update(items => (before.items = change(items)))
    setOffersCheck(before)
    // Bind this offer to the revision made at settlement, not to the list
    // visible when its DELETE began. An intervening poll may have replaced it.
    if (withdrawnId) setWithdrawChecks(current => ({ ...current, [withdrawnId]: before }))
    offers.reload()
  }

  const sendAccessOffer = () => grantReady({ ...grantDraft, via: 'handle' }) && action.run('send-offer', async () => {
    const who = `@${accessHandle.trim().replace(/^@/, '')}`
    const response = await fetch('/api/connect/offers', {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ handle: accessHandle.trim(), agent: accessAgent }),
    }).catch(() => null)
    if (response && !response.ok && response.status < 500) {
      const refusal = await missingRoute(response)
      if (refusal) throw refusal
      setGrantMode('command')
      throw new ServerError('This Möbius can’t send offers by @handle yet. Paste their command instead, or update Möbius.')
    }
    const sent = response?.ok ? await response.json().catch(() => null) : null
    const outcome = sent && SENT_OUTCOME.get(sent.status)
    const sentTo = sent?.handle ? `@${sent.handle}` : who
    settleOffers()
    outbound.reload()
    if (!outcome) {
      throw await unknownOutcome(response?.ok ? null : response, `Couldn’t confirm whether the offer to ${who} was sent. Check the offers listed below before sending it again.`)
    }
    closeSharing()
    setRevokeNotice(response.status === 202
      ? `Their Möbius didn’t confirm the offer to ${sentTo} yet. It may still arrive. Until they accept, you can withdraw it below; after that, end their access ${REVOKE_THERE} instead.`
      : outcome(sentTo))
  }, 'Couldn’t send the offer.')

  // Withdrawing only cancels a waiting offer, and the platform answers the
  // same whether or not they had already accepted it. So it never says access
  // ended: a gone offer may now be access, which only Revoke removes.
  const withdrawAccessOffer = offer => action.run(`withdraw:${offer.id}`, async () => {
    const who = `@${offer.handle}`
    const response = await fetch(`/api/connect/offers/sent/${offer.id}`, { method: 'DELETE', headers: headers() }).catch(() => null)
    const answered = response && response.status < 500
    // Null for a missing route; a 404 with the platform's own reason means it's already gone.
    const refusal = answered && !response.ok ? await missingRoute(response) : undefined
    if (refusal && response.status !== 404) throw refusal
    // Only the offers list decides what's shown here. The machines list is
    // refreshed too, since an accepted offer appears there, but never awaited:
    // a slow or failing machines list must not hold the withdraw's answer.
    outbound.reload()
    settleOffers(items => items, offer.id)
    if (refusal === null) throw new ServerError('This Möbius can’t withdraw offers yet. Update Möbius to withdraw it.')
    if (!answered) {
      throw await unknownOutcome(response, `Couldn’t confirm whether the offer to ${who} was withdrawn. If they already accepted it, withdrawing doesn’t remove their access; end it ${REVOKE_THERE} once that list loads.`)
    }
    setRevokeNotice(`The offer to ${who} is no longer waiting. If they already accepted it, withdrawing doesn’t remove their access; end it ${REVOKE_THERE}.`)
  }, 'Couldn’t withdraw the offer.')

  const acceptAccessOffer = offer => action.run(`accept:${offer.id}`, async () => {
    const response = await fetch(`/api/connect/offers/received/${offer.id}/accept`, { method: 'POST', headers: headers() }).catch(() => null)
    if (response && !response.ok && response.status < 500) {
      const refusal = await missingRoute(response)
      throw refusal || new ServerError('This Möbius can’t accept offers yet. Update Möbius to accept it.')
    }
    // Only the platform's saved state says it was accepted; a lost answer may
    // still have added the machine.
    const accepted = (response?.ok ? await response.json().catch(() => null) : null)?.status === 'accepted'
    // An accepted offer leaves the list now; Machines shows it once it loads.
    settleOffers(accepted ? items => items.filter(item => item.id !== offer.id) : undefined)
    hosts.reload()
    if (!accepted) {
      throw await unknownOutcome(response?.ok ? null : response, `Couldn’t confirm that @${offer.from_handle}’s offer was accepted. Check Machines you control before answering it again.`)
    }
  }, `Couldn’t accept @${offer.from_handle}’s offer.`)

  const declineAccessOffer = offer => action.run(`decline:${offer.id}`, async () => {
    const response = await fetch(`/api/connect/offers/received/${offer.id}/decline`, { method: 'POST', headers: headers() }).catch(() => null)
    const answered = response && response.status < 500
    // Null for a missing route; a 404 with the platform's own reason means it's already gone.
    const refusal = answered && !response.ok ? await missingRoute(response) : undefined
    if (refusal && response.status !== 404) throw refusal
    settleOffers(answered && refusal !== null ? items => items.filter(item => item.id !== offer.id) : undefined)
    if (refusal === null) throw new ServerError('This Möbius can’t decline offers yet. Update Möbius to decline it.')
    if (!answered) throw await unknownOutcome(response, `Couldn’t confirm that @${offer.from_handle}’s offer was declined.`)
  }, 'Couldn’t decline the offer.')

  const reconnectOutboundAccess = connection => action.run(`reconnect:${connection.id}`, async () => {
    const response = await fetch(`/api/connect/outbound/${connection.id}/reconnect`, { method: 'POST', headers: headers() })
    if (!response.ok) {
      // A Möbius without this route answers with the framework's bare 404 or
      // 405, not a reason; stop offering an action it can't perform.
      const refusal = await missingRoute(response)
      if (refusal) throw refusal
      setReconnectSupported(false)
      throw new ServerError('This Möbius can’t reconnect access yet. Update Möbius, or remove the access and grant it again.')
    }
    // The sequenced list stays the only source of what's shown. Mark the list
    // as it stands when the refresh begins (this no-op change also drops any
    // older read still out), so the check below can tell a read made after
    // the reconnect from one made before it.
    const before = {}
    outbound.update(items => {
      before.items = items
      return items
    })
    // The POST's answer, not a possibly hung list read, releases this action.
    // A newer poll can independently show the running service (and Revoke).
    const generation = (reconnectGeneration.current[connection.id] || 0) + 1
    reconnectGeneration.current[connection.id] = generation
    outbound.reload().then(() => {
      if (generation === reconnectGeneration.current[connection.id]) setReconnectCheck({ id: connection.id, label: connection.label, before })
    })
  }, `Couldn’t reconnect ${connection.label}.`)

  const revokeOutboundAccess = connection => action.run(`revoke:${connection.id}`, async () => {
    const response = await fetch(`/api/connect/outbound/${connection.id}`, { method: 'DELETE', headers: headers() })
    if (!response.ok && response.status !== 404) throw await serverError(response)
    const result = response.ok ? await response.json().catch(() => null) : null
    reconnectGeneration.current[connection.id] = (reconnectGeneration.current[connection.id] || 0) + 1
    setConfirmation(null)
    // Access always ends here; only the other Möbius's own record may lag.
    setRevokeNotice(result?.remote_notified === false
      ? `${connection.label} no longer has access. Its Möbius couldn’t be reached, so it may still list this connection as offline.`
      : null)
    outbound.update(items => items.filter(item => item.id !== connection.id))
    window.mobius.signal('item_deleted', { type: 'outbound_access' })
    await outbound.reload()
  }, 'Couldn’t confirm that access was revoked.')

  return <div className="cn-root">
    <style>{CSS}</style>
    <header className="cn-head">
      <div className="cn-head-inner">
        <BrandMark appId={appId}/>
        <div className="cn-head-copy">
          <h1 className="cn-title">Connect</h1>
        </div>
      </div>
    </header>
    <main className="cn-shell">
      <div aria-live="polite">
        {action.error ? <div className="cn-message cn-error">{action.error}</div> : null}
        {notices.map(list => <div className="cn-message cn-notice" key={list.notice.title}>
          <strong>{list.notice.title}</strong>
          {list.notice.message}{list.status === 'stale' ? ' Showing the last successful list; remote actions are paused until it refreshes.' : ''}
        </div>)}
        {offers.status === 'ready' && !offersShapeValid ? <div className="cn-message cn-notice" role="status">
          Access offers returned an incomplete list. Showing the last valid offers, if available; offer changes are paused until it refreshes.
        </div> : null}
      </div>

      {hosts.status === 'loading' ? <div className="cn-loading" role="status">Loading Connect…</div> : null}

      <div className="cn-tabs" role="tablist" aria-label="Connect sections" onKeyDown={onTabKeyDown}>
        <button className="cn-tab" type="button" role="tab" id="cn-tab-machines" ref={machinesTab} tabIndex={onMachines ? 0 : -1} aria-controls="cn-panel-machines" aria-selected={onMachines} onClick={() => selectTab('machines')}>Machines</button>
        <button className="cn-tab" type="button" role="tab" id="cn-tab-shared" ref={sharedTab} tabIndex={onMachines ? -1 : 0} aria-controls="cn-panel-shared" aria-selected={!onMachines} onClick={() => selectTab('shared')}>Shared Möbius{onMachines && directory.unread > 0 ? <span className="cn-tab-badge" aria-label={`${directory.unread} unread invitations`}>{directory.unread}</span> : null}</button>
      </div>
      <div className="cn-tab-panel" id="cn-panel-machines" role="tabpanel" aria-labelledby="cn-tab-machines" hidden={!onMachines}>
      <ReceivedOffers
        offers={receivedOffers}
        pending={action.pending}
        stale={!offersReady || offersSettling}
        onAccept={acceptAccessOffer}
        onDecline={declineAccessOffer}
      />
      {hosts.status === 'ready' || machinesStale ? <section className={`cn-section${receivedOffers.length ? '' : ' cn-section-first'}`} aria-labelledby="cn-machines">
        <div className="cn-section-head">
          <div className="cn-section-heading">
            <h2 className="cn-secttitle" id="cn-machines">Machines you control</h2>
            <span className="cn-count">{hosts.items.length}</span>
          </div>
          <button className="cn-btn cn-btn-ghost cn-btn-sm" onClick={() => setAddingMachine(open => !open)} disabled={machinesStale && !addingMachine}>
            {addingMachine ? 'Cancel' : <><Plus size={16}/>Add machine</>}
          </button>
        </div>

        {addingMachine ? <form className="cn-inline-form cn-machine-form" onSubmit={event => { event.preventDefault(); addMachine() }}>
          <label className="cn-field">
            <span className="cn-label">Name</span>
            <input
              className="cn-input"
              placeholder="My MacBook"
              value={newName}
              maxLength={80}
              autoFocus
              onChange={event => setNewName(event.target.value)}
            />
          </label>
          <button className="cn-btn" type="submit" disabled={pending('add-machine') || machinesStale}>
            {pending('add-machine') ? 'Creating…' : 'Continue'}
          </button>
        </form> : null}

        {pairing ? <PairingPanel
          key={pairing.id}
          stale={machinesStale}
          pairing={pairing}
          onDone={() => setPairing(null)}
          onReplace={() => showCommand(pairing.id, true)}
        /> : null}

        {hosts.items.length ? <div className="cn-list">
          {hosts.items.map(host => <MachineRow
            key={host.id}
            host={host}
            headers={headers}
            stale={machinesStale}
            expanded={expandedId === host.id}
            deleting={pending(`remove:${host.id}`)}
            removeConfirming={confirmation?.kind === 'remove' && confirmation.id === host.id}
            renaming={renamingId === host.id}
            renameValue={renameValue}
            renameError={renamingId === host.id ? renameError : null}
            saving={pending(`rename:${host.id}`)}
            tails={tails}
            stopConfirmingId={confirmation?.kind === 'stop' ? confirmation.id : null}
            pending={action.pending}
            onExpand={() => {
              setConfirmation(null)
              setRenamingId(null)
              setExpandedId(current => current === host.id ? null : host.id)
            }}
            onPair={() => showCommand(host.id)}
            onRemove={() => removeMachine(host)}
            onRemoveConfirm={() => setConfirmation({ kind: 'remove', id: host.id })}
            onRemoveCancel={() => setConfirmation(null)}
            onRenameStart={() => {
              setConfirmation(null)
              setRenameValue(host.name)
              setRenameError(null)
              setRenamingId(host.id)
            }}
            onRenameChange={value => {
              setRenameError(null)
              setRenameValue(value)
            }}
            onRenameSave={() => saveRename(host)}
            onRenameCancel={cancelRename}
            onStopConfirm={command => {
              setExpandedId(host.id)
              setRenamingId(null)
              setConfirmation({ kind: 'stop', id: command.id })
            }}
            onStopKeep={() => setConfirmation(null)}
            onStop={command => stopCommand(host, command)}
            updateConfirming={confirmation?.kind === 'update' && confirmation.id === host.id}
            updating={pending(`update:${host.id}`)}
            updateResult={updateResults[host.id] ?? null}
            onUpdate={() => {
              setExpandedId(host.id)
              setRenamingId(null)
              setConfirmation({ kind: 'update', id: host.id })
            }}
            onUpdateConfirm={() => runRunnerUpdate(host)}
            onUpdateCancel={() => setConfirmation(null)}
          />)}
        </div> : <div className="cn-empty-row">No machines added.</div>}
      </section> : null}

      {outboundShown || sentOffers.length || revokeNotice ? <OutboundAccess
        connections={outbound.items}
        connectionsShown={outboundShown}
        stale={outboundStale}
        revokeNotice={revokeNotice}
        open={sharingOpen}
        label={accessLabel}
        command={accessCommand}
        agent={accessAgent}
        agentSupported={grantDraft.agentSupported}
        pending={action.pending}
        confirmingId={confirmation?.kind === 'revoke' ? confirmation.id : null}
        onOpen={() => setSharingOpen(true)}
        onCancel={closeSharing}
        onLabel={setAccessLabel}
        onCommand={setAccessCommand}
        onAgent={setAccessAgent}
        onToggleAgent={setOutboundAgent}
        onGrant={grantOutboundAccess}
        onConfirm={id => setConfirmation({ kind: 'revoke', id })}
        onKeep={() => setConfirmation(null)}
        onRevoke={revokeOutboundAccess}
        onReconnect={reconnectOutboundAccess}
        reconnectSupported={reconnectSupported}
        handleSupported={offersSupported}
        mode={grantMode}
        handle={accessHandle}
        sentOffers={sentOffers}
        offersPaused={!offersReady}
        offersSettling={offersSettling}
        settlingWithdrawIds={settlingWithdrawIds}
        onMode={setGrantMode}
        onHandle={setAccessHandle}
        onSendOffer={sendAccessOffer}
        onWithdrawOffer={withdrawAccessOffer}
      /> : null}
      </div>
      <div className="cn-tab-panel cn-shared-panel" id="cn-panel-shared" role="tabpanel" aria-labelledby="cn-tab-shared" hidden={onMachines}>
        <BrowserAccessSection headers={headers} poll={!onMachines} confirmation={confirmation} setConfirmation={setConfirmation} onAction={clearRevokeNotice}/>
        <SharedWithMe directory={directory}/>
      </div>
    </main>
  </div>
}
