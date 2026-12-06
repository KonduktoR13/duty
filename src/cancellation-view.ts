import type { PayrollContext } from './personal'
import { wall } from './personal'
import { cancelled, cancelledLinkedEvent, cancellationMatches, reconcileCancellations, shiftTargets, targetDate } from './shift-cancellations'
import type { MonthRecord } from './types'
import type { CancellationTarget, PersonalEvent } from './personal-types'
import { esc } from './ui'
import { MONTHS } from './schedule'

const dayWords = (wallTime: string) => `${Number(wallTime.slice(8, 10))} ${MONTHS[Number(wallTime.slice(5, 7)) - 1]}`
const kindLabel = (t: CancellationTarget) => t.kind === 'home' ? 'Koduvalve' : 'Смена'
const codeLabel = (t: CancellationTarget) => t.raw === '16+8' ? '24' : t.raw

export function shiftTime(t: CancellationTarget) {
  const start = wall(t.start), end = wall(t.end)
  return targetDate(t) !== end.slice(0, 10)
    ? `с ${start.slice(11, 16)} до ${end.slice(11, 16)} ${dayWords(end)}`
    : `${start.slice(11, 16)}–${end.slice(11, 16)}`
}
export function shiftLabel(t: CancellationTarget) {
  return `${kindLabel(t)} · ${codeLabel(t)} · ${shiftTime(t)}`
}
export function cancellationStatus(e: PersonalEvent, targets: CancellationTarget[], months: MonthRecord[] = []) {
  const c = e.cancellation!
  const exists = targets.some(t => cancellationMatches(c.target, t, months, e.owner))
  if (c.state === 'active') return exists ? 'Отменена вами' : 'Источник недоступен · отмена сохранена'
  if (exists) return 'Смена появилась снова · прежняя отмена не применяется'
  return c.state === 'changed' ? 'Смена изменилась · прежняя отмена не применяется' : 'Смены больше нет в источнике · отмена завершена'
}
export function cancellationDayView(c: PayrollContext, date: string) {
  const targets = shiftTargets(c.months, c.config.owner, c.events)
  const history = reconcileCancellations(c.months, c.events).filter(e => e.kind === 'cancel' && e.owner === c.config.owner && e.start === date)
  const active = history.filter(e => e.cancellation?.state === 'active')
  const available = targets.map((t, index) => ({ t, index })).filter(({ t }) => !(targetDate(t) !== date || cancelled(t, active, c.months) || (t.eventId && cancelledLinkedEvent(c.events.find(e => e.id === t.eventId)!, active))))
  // The card already lists the shifts with their times above; repeat the time
  // only when two shifts of the day would otherwise look the same.
  const ambiguous = (t: CancellationTarget) => available.filter(({ t: other }) => other.kind === t.kind && codeLabel(other) === codeLabel(t)).length > 1
  const controls = available.map(({ t, index }) =>
    `<div class="cancellation-row"><span>${esc(`${kindLabel(t)} ${codeLabel(t)}${ambiguous(t) ? ' · ' + shiftTime(t) : ''}`)}</span><button class="danger-action" data-cancel-shift="${index}">Отменить ${t.kind === 'home' ? 'дежурство' : 'смену'}</button></div>`,
  ).join('')
  const rows = history.map(e => `<div class="cancellation-row cancelled-record"><div><s>${esc(shiftLabel(e.cancellation!.target))}</s><small>${esc(cancellationStatus(e, targets, c.months))}</small></div><button data-restore-shift="${esc(e.id)}">${e.cancellation!.state === 'active' && targets.some(t => cancellationMatches(e.cancellation!.target, t, c.months, e.owner)) ? 'Восстановить смену' : e.cancellation!.state === 'active' ? 'Снять отмену' : 'Скрыть отметку'}</button></div>`).join('')
  return controls || rows ? `<section class="cancellation-controls" aria-label="Отмена смен">${controls}${rows}</section>` : ''
}
export function cancellationAgendaRow(e: PersonalEvent, targets: CancellationTarget[]) {
  return `<button class="personal-event-row cancelled-record" data-cancel-day="${esc(e.start)}" data-sort-date="${esc(e.start)}"><span aria-hidden="true">⊘</span><span><s>${esc(shiftLabel(e.cancellation!.target))}</s><small>${esc(cancellationStatus(e, targets))}</small></span></button>`
}
