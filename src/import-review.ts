import type { Candidate, MonthRecord } from './types'
import { candidateForMonth } from './roster'
import { esc } from './ui'
import type { DayMark } from './types'

function miniTone(marks: DayMark[]) {
  if (marks.some((mark) => mark.kind === 'hours' && mark.hours >= 16)) return 'duty'
  if (marks.some((mark) => mark.kind === 'hours')) return 'day'
  if (marks.some((mark) => mark.kind === 'tentative')) return 'tentative'
  if (marks.some((mark) => mark.kind === 'home')) return 'home'
  if (marks.some((mark) => mark.kind === 'leave')) return 'leave'
  return marks.length ? 'other' : ''
}

// Small read-only month grid so the user can recognise their schedule before saving.
export function miniMonth(month: string, marks: DayMark[]) {
  const first = new Date(month + '-01T12:00:00')
  const offset = (first.getDay() + 6) % 7
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const cells = Array.from({ length: offset }, () => '<i></i>')
  let work = 0
  for (let day = 1; day <= days; day++) {
    const date = `${month}-${String(day).padStart(2, '0')}`
    const tone = miniTone(marks.filter((mark) => mark.date === date))
    if (tone === 'duty' || tone === 'day') work++
    cells.push(`<span class="${tone}"${tone ? ` title="${esc(marks.filter((mark) => mark.date === date).map((mark) => mark.raw).join(' + '))}"` : ''}>${day}</span>`)
  }
  return `<div class="mini-month" role="img" aria-label="Превью месяца: рабочих дней ${work}"><div class="mini-week">${['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((d) => `<b>${d}</b>`).join('')}</div><div class="mini-grid">${cells.join('')}</div></div>`
}

export function importReview(candidate: Candidate, previous?: MonthRecord, month?: string) {
  const before = previous ? candidateForMonth(previous, candidate.number)?.marks || [] : []
  const display = (marks: typeof before, day: string) =>
    marks
      .filter((mark) => mark.date === day)
      .map((mark) => mark.raw)
      .sort()
      .join(' + ') || '—'
  const days = [...new Set([...before, ...candidate.marks].map((mark) => mark.date))].sort()
  const changed = days.filter((day) => display(before, day) !== display(candidate.marks, day))
  const unknown = candidate.marks.filter((mark) => mark.kind === 'other')
  const hours = candidate.marks.reduce(
    (sum, mark) => sum + (mark.kind === 'hours' ? mark.hours : 0),
    0,
  )
  return (
    `<p><b>${esc(candidate.number)}</b> · ${hours} ч по PDF${previous ? ` · изменено дней: ${changed.length}` : ''}</p>` +
    (month ? miniMonth(month, candidate.marks) : '') +
    (unknown.length
      ? `<aside class="sync-warning"><b>Проверьте неизвестные отметки: ${unknown.length}</b><span>${unknown.map((mark) => `${mark.date.slice(8)}: ${esc(mark.raw)}`).join(' · ')}</span></aside>`
      : '') +
    (previous
      ? `<ul class="import-diff">${changed.map((day) => `<li><b>${day.slice(8)}</b><span>${esc(display(before, day))} → ${esc(display(candidate.marks, day))}</span></li>`).join('')}</ul><p>Предыдущую версию можно будет вернуть в разделе «Графики». События Google изменятся только после синхронизации.</p>`
      : '<p>Проверьте свой D-номер и часы. Коды PDF сохраняются без изменений.</p>')
  )
}
