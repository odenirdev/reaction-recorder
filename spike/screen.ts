// Screen state, technical log and the copyable error/report dialog.

import { Capacitor } from '@capacitor/core'

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

// Which screen is visible; CSS in index.html hides controls per state.
export type ScreenState = 'empty' | 'ready' | 'recording' | 'result'
export const setState = (state: ScreenState) => {
  document.body.dataset.state = state
}

const logEl = $<HTMLPreElement>('log')

export const log = (msg: string) => {
  logEl.textContent += msg + '\n'
}

// Supplied by the entry module: what only the capture side knows.
let report: { route: () => string | undefined; recover: () => void } = { route: () => undefined, recover: () => {} }
export function configureReport(hooks: typeof report) {
  report = hooks
}

const errorDialog = $<HTMLDialogElement>('errorDialog')
const errorText = $<HTMLPreElement>('errorText')
const copyErrorBtn = $<HTMLButtonElement>('copyError')
$<HTMLButtonElement>('closeError').addEventListener('click', () => errorDialog.close())
copyErrorBtn.addEventListener('click', () => {
  navigator.clipboard
    .writeText(errorText.textContent ?? '')
    .then(() => (copyErrorBtn.textContent = 'Copiado'))
    // Clipboard can be refused; the text stays selectable for a manual copy.
    .catch(() => (copyErrorBtn.textContent = 'Selecione e copie o texto'))
})

// Capacitor rejections are Errors with an extra `code`; anything else is serialized as-is.
function describeError(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as Error & { code?: unknown }).code
    return [`${err.name}: ${err.message}`, code === undefined ? '' : `code: ${String(code)}`, err.stack ?? '']
      .filter(Boolean)
      .join('\n')
  }
  try {
    return JSON.stringify(err, null, 2) ?? String(err)
  } catch {
    return String(err)
  }
}

/** Copyable report dialog: shared by errors and the result screen's "Log" button. */
export function showReport(title: string, summary: string, details: string[]) {
  $<HTMLHeadingElement>('errorTitle').textContent = title
  $<HTMLParagraphElement>('errorSummary').textContent = summary
  const route = report.route()
  errorText.textContent = [
    `time: ${new Date().toISOString()}`,
    `app: ${Capacitor.isNativePlatform() ? 'iOS app (native audio)' : 'web'}${route ? `, route ${route}` : ''}`,
    `device: ${navigator.userAgent}`,
    ...details,
    '',
    '--- log ---',
    logEl.textContent ?? '',
  ].join('\n')
  copyErrorBtn.textContent = 'Copiar'
  if (!errorDialog.open) errorDialog.showModal()
}

$<HTMLButtonElement>('showLog').addEventListener('click', () => showReport('Log técnico', '', []))

/** Full report: where it failed, the error, the device and the whole log. */
export function showError(err: unknown, step = 'unknown step') {
  const message = err instanceof Error ? err.message : String(err)
  log(`error (${step}): ${message}`)
  report.recover()
  showReport('Algo deu errado', `Etapa: ${step}`, [`step: ${step}`, '', describeError(err)])
}

window.addEventListener('error', (e) => showError(e.error ?? e.message, 'uncaught error'))
window.addEventListener('unhandledrejection', (e) => showError(e.reason, 'unhandled promise'))
