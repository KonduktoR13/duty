import type { WorkInterval } from "./intervals";
import { humanMonth } from "./schedule";
import { candidateForMonth } from "./roster";
import { analyzeMonth, type AnalysisCheck } from "./month-analysis";
import { esc, icon, plural } from "./ui";
import { salaryForecast } from "./salary-calculation";
import {
  rankEmployeeWorkload,
  type EmployeeWorkloadSort,
} from "./employee-workload";
import type { MonthRecord, SalarySettings } from "./types";
function formatAnalysisHours(value: number) {
  return String(Math.round(value * 10) / 10).replace(".", ",") + " ч";
}

function money(value: number) {
  return (
    new Intl.NumberFormat("ru-RU", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value) + " €"
  );
}

function rate(value: number) {
  return (
    new Intl.NumberFormat("ru-RU", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(value) + " €/ч"
  );
}

function analysisRule(check: AnalysisCheck) {
  const icon =
    check.tone === "ok" ? "✓" : check.tone === "attention" ? "!" : "i";
  const findings = check.findings?.length
    ? '<ul class="analysis-findings">' +
      check.findings
        .map((finding) => "<li>" + esc(finding) + "</li>")
        .join("") +
      "</ul>"
    : "";
  return (
    '<details class="analysis-rule ' +
    check.tone +
    '" id="analysis-' +
    check.id +
    '"' +
    (check.tone === "attention" ? " open" : "") +
    "><summary><i>" +
    icon +
    "</i><span><b>" +
    esc(check.title) +
    "</b><small>" +
    esc(check.value) +
    "</small></span><em>⌄</em></summary>" +
    findings +
    "<p>" +
    esc(check.explanation) +
    "</p></details>"
  );
}

function issueCountLabel(count: number) {
  const remainder = count % 100;
  const ending =
    remainder >= 11 && remainder <= 14
      ? "пунктов"
      : count % 10 === 1
        ? "пункт"
        : count % 10 >= 2 && count % 10 <= 4
          ? "пункта"
          : "пунктов";
  return `${count} ${ending} для проверки`;
}

function employeeWorkloadView(
  months: MonthRecord[],
  monthId: string,
  currentDelta: string,
  sort: EmployeeWorkloadSort,
  personalIntervals?: WorkInterval[],
) {
  const rows = rankEmployeeWorkload(months, monthId, sort, personalIntervals ? { owner: currentDelta, intervals: personalIntervals } : undefined);
  if (!rows.length) return "";
  const own = rows.find((row) => row.deltaNumber === currentDelta);
  const position = own
    ? ` · ${esc(currentDelta)}: ${own.rank} из ${rows.length}`
    : "";
  const sortLabel = sort === "total" ? "Всего" : "За месяц";
  const sortHeader = (
    mode: EmployeeWorkloadSort,
    label: string,
    description: string,
  ) =>
    `<th scope="col" class="employee-workload-sort" aria-sort="${sort === mode ? "descending" : "none"}"><button id="employee-workload-sort-${mode}" data-workload-sort="${mode}" aria-label="${description}, по убыванию"><span class="workload-metric-header"><span>${label}</span><span class="workload-sort-arrow" aria-hidden="true">${sort === mode ? "↓" : "↕"}</span></span></button></th>`;
  return `<details class="employee-workload" id="employee-workload" data-month="${esc(monthId)}" data-sort="${sort}">
    <summary id="employee-workload-toggle"><span class="employee-workload-icon" aria-hidden="true">${icon("analysis")}</span><span class="employee-workload-copy"><b>Нагрузка сотрудников</b><small>D-номеров: ${rows.length}${position} · ${sortLabel}</small></span><i aria-hidden="true">⌄</i></summary>
    <div class="employee-workload-content">
      <table aria-label="Рейтинг сотрудников по рабочим часам за ${esc(humanMonth(monthId))}" aria-describedby="employee-workload-note">
        <caption>Часы · ${esc(humanMonth(monthId))}</caption>
        <colgroup><col class="workload-rank-col"><col class="workload-employee-col"><col class="workload-hours-col"><col class="workload-hours-col"></colgroup>
        <thead><tr><th scope="col" aria-label="Место в рейтинге">№</th><th scope="col">D-номер</th>${sortHeader("month", "Месяц", "Сортировать по часам за месяц")}${sortHeader("total", "Всего", "Сортировать по общим часам")}</tr></thead>
        <tbody>${rows
          .map(
            (
              row,
            ) => `<tr${row.deltaNumber === currentDelta ? ' class="employee-workload-own"' : ""}>
          <td class="workload-rank">${row.rank}</td><th scope="row"><span class="workload-employee">${esc(row.deltaNumber)}${row.deltaNumber === currentDelta ? '<small class="workload-you">Вы</small>' : ""}</span></th>
          <td><span class="workload-hours">${String(row.monthHours).replace(".", ",")}</span></td><td><span class="workload-hours">${String(row.totalHours).replace(".", ",")}</span>${row.availableMonths < months.length ? `<small class="workload-coverage">${row.availableMonths} из ${months.length} мес.</small>` : ""}</td>
        </tr>`,
          )
          .join("")}</tbody>
      </table>
      <p class="workload-sort-hint">Нажмите заголовок, чтобы сравнить по месяцу или общей сумме.</p>
      <details class="workload-explanation"><summary>Как считаются часы</summary><p id="employee-workload-note">${personalIntervals ? "Ваша строка учитывает ручные изменения и отмены; остальные сотрудники — по PDF. " : ""}Сортировка — по убыванию. При равных часах сотрудники делят место. Переходящие смены делятся по полуночи; V и возможные выходы # не включены. Всего — за загруженные месяцы (${months.length}). Без соседних графиков данные на границах могут быть неполными.</p></details>
      ${sourceRosterIncomplete(months, monthId) ? '<p class="employee-workload-note">В сохранённом графике доступны не все D-номера. Для полного списка импортируйте PDF повторно.</p>' : ""}
    </div>
  </details>`;
}

function sourceRosterIncomplete(months: MonthRecord[], monthId: string) {
  const source = months.find((month) => month.id === monthId);
  return (
    source && (!source.candidates?.length || source.rosterComplete === false)
  );
}

export function analysisView(
  month: MonthRecord,
  months: MonthRecord[],
  currentDelta: string,
  salarySettings: SalarySettings,
  workloadSort: EmployeeWorkloadSort = "month",
  personalIntervals?: WorkInterval[],
) {
  if (!months.length)
    return '<section class="analysis-empty"><div>◔</div><h2>Сначала добавьте график</h2><p>Анализ выполняется только на устройстве по данным импортированного PDF.</p><button class="primary" id="import">Импортировать PDF</button></section>';
  const navigation =
    '<nav class="months analysis-months"><button id="prev" aria-label="Предыдущий месяц">‹</button><button id="picker" aria-label="Выбрать месяц"><span class="month-title">' +
    humanMonth(month.id) +
    '</span></button><button id="next" aria-label="Следующий месяц">›</button></nav>';
  const source = months.find((item) => item.id === month.id);
  const employeeWorkload = employeeWorkloadView(
    months,
    month.id,
    currentDelta,
    workloadSort,
    personalIntervals,
  );
  if (!source || !candidateForMonth(source, currentDelta))
    return (
      navigation +
      '<section class="analysis-empty compact"><div>—</div><h2>Нет данных для ' +
      esc(currentDelta) +
      "</h2><p>Для " +
      humanMonth(month.id) +
      " график не загружен или в PDF нет выбранного D-номера.</p></section>" +
      employeeWorkload
    );
  const analysis = analyzeMonth(
    months,
    month.id,
    currentDelta,
    personalIntervals,
  );
  const salary = salaryForecast(
    month.id,
    analysis.calendarNightHours,
    salarySettings,
    {
      homeDutyHours: analysis.calendarHomeDutyHours,
      publicHolidayHours: analysis.publicHolidayHours,
      vacationDays: analysis.paidVacationDays,
    },
  );
  const salaryRow = (label: string, value: number, detail = "") =>
    "<div><span>" +
    label +
    "</span><b>+ " +
    money(value) +
    "</b>" +
    (detail ? "<small>" + detail + "</small>" : "") +
    "</div>";
  const replacement =
    salary.replacementAllowance === undefined
      ? ""
      : salaryRow(
          "Asendamise tasu · " +
            String(salarySettings.replacementPercent).replace(".", ",") +
            "%",
          salary.replacementAllowance,
        );
  const homeDuty = salary.homeDutyHours
    ? salaryRow(
        "Valveaeg · " +
          String(salarySettings.homeDutyPercent).replace(".", ",") +
          "%",
        salary.homeDutyPremium,
        formatAnalysisHours(salary.homeDutyHours) +
          " × " +
          money(salary.homeDutyHourlyPremium) +
          "/ч",
      )
    : "";
  const holiday = salary.publicHolidayHours
    ? salaryRow(
        "Töö riiklikul pühal · 100%",
        salary.publicHolidayPremium,
        formatAnalysisHours(salary.publicHolidayHours) +
          " × " +
          money(salary.publicHolidayHourlyPremium) +
          "/ч",
      )
    : "";
  const vacation =
    salary.vacationPay === undefined
      ? ""
      : salaryRow(
          "Puhkusetasu · оценка",
          salary.vacationPay,
          salary.vacationDays +
            " дн. × " +
            money(salarySettings.vacationDailyRate),
        );
  const baseDetail = salary.vacationDays
    ? "<small>Месячная ставка " +
      money(salarySettings.baseSalary) +
      "; часть за месяц оценочная</small>"
    : "";
  const leaveWarning = salary.vacationDays
    ? " При отпуске уменьшение põhipalk оценивается по календарным дням и может отличаться от бухгалтерского табеля."
    : "";
  const salaryCard =
    '<section class="salary-forecast"><div class="salary-head"><div><small>Прогноз · до налогов</small><h2>Зарплатные показатели</h2></div><button id="analysis-salary-settings" aria-label="Настроить расчёт зарплаты">⚙</button></div><div class="salary-grid"><div><span>Põhipalk' +
    (salary.vacationDays ? " · часть месяца" : "") +
    "</span><b>" +
    money(salary.basePay) +
    "</b>" +
    baseDetail +
    "</div><div><span>Часовая ставка</span><b>" +
    rate(salary.hourlyRate) +
    "</b></div><div><span>Ночные часы месяца · 22–06</span><b>" +
    formatAnalysisHours(salary.nightHours) +
    '</b></div><div class="salary-night"><span>Öötöö 25%</span><b>+ ' +
    money(salary.nightPremium) +
    "</b><small>" +
    money(salary.nightHourlyPremium) +
    "/ч после округления</small></div>" +
    homeDuty +
    holiday +
    vacation +
    replacement +
    '</div><div class="salary-totals"><div><span>Примерно начислено · bruto</span><b>' +
    money(salary.gross) +
    '</b></div><div class="salary-net"><span>Примерно на руки · neto</span><strong>' +
    money(salary.net) +
    "</strong></div><details><summary>Удержания: − " +
    money(salary.unemployment + salary.fundedPension + salary.incomeTax) +
    "</summary><small>Töötuskindlustus: " +
    money(salary.unemployment) +
    " · kogumispension: " +
    money(salary.fundedPension) +
    " · tulumaks: " +
    money(salary.incomeTax) +
    ". Maksuvaba tulu: " +
    money(salarySettings.taxFreeAllowance) +
    ".</small></details></div><p>Норма месяца: <b>" +
    salary.normHours +
    " ч · " +
    salary.normDays +
    " раб. дн.</b> По плановому D-графику. Не включены непредсказуемые больничные, премии и сверхурочные." +
    leaveWarning +
    "</p></section>";
  const totalParts = analysis.homeDutyHours
    ? "<span>+ " +
      formatAnalysisHours(analysis.homeDutyHours) +
      " valveaeg отдельно</span>"
    : personalIntervals
      ? "<span>По личному плану с вашими изменениями</span>"
      : "<span>По графику, с 1-го по последний день месяца</span>";
  const tentative = analysis.tentativeHours
    ? '<p class="analysis-tentative">Возможные выходы # не включены: ' +
      formatAnalysisHours(analysis.tentativeHours) +
      "</p>"
    : "";
  const leave = analysis.leaveDays
    ? "<div><b>" +
      analysis.leaveDays +
      "</b><span>" +
      plural(analysis.leaveDays, ["день", "дня", "дней"]) +
      " с отпуском</span></div>"
    : "";
  // Zero tiles carry no information; show only what the month contains.
  const metricTiles =
    (analysis.operationalShiftCount
      ? "<div><b>" +
        analysis.operationalShiftCount +
        "</b><span>" +
        plural(analysis.operationalShiftCount, [
          "оперативная смена",
          "оперативные смены",
          "оперативных смен",
        ]) +
        " · 24 ч</span></div>"
      : "") +
    (analysis.workdayCount
      ? "<div><b>" +
        analysis.workdayCount +
        "</b><span>" +
        plural(analysis.workdayCount, [
          "служебный рабочий день",
          "служебных рабочих дня",
          "служебных рабочих дней",
        ]) +
        "</span></div>"
      : "") +
    (analysis.homeDutyHours
      ? "<div><b>" +
        formatAnalysisHours(analysis.homeDutyHours) +
        "</b><span>valveaeg · V</span></div>"
      : "") +
    leave;
  const metrics = metricTiles
    ? '<section class="analysis-metrics">' + metricTiles + "</section>"
    : "";
  const fullShiftsDiffer =
    Math.abs(analysis.workHours - analysis.calendarHours) >= 0.05;
  const fullShifts = fullShiftsDiffer
    ? "<span>Полные смены месяца: <b>" +
      formatAnalysisHours(analysis.workHours) +
      "</b> — " +
      (analysis.workHours > analysis.calendarHours
        ? "с учётом смены, переходящей в следующий месяц"
        : "без части смены из предыдущего месяца") +
      "</span>"
    : "";
  const monthDayHours =
    Math.round((analysis.calendarHours - analysis.calendarNightHours) * 10) /
    10;
  const boundary =
    !analysis.hasPreviousMonth ||
    !analysis.hasFollowingMonth ||
    analysis.incompleteDays.length > 0
      ? '<aside class="analysis-boundary"><b>Границы месяца видны не полностью</b><span>Для проверки отдыха нужны соседние месяцы с номером ' +
        esc(currentDelta) +
        ". " +
        (analysis.incompleteDays.length
          ? "Не подтверждено продолжение смен: " +
            analysis.incompleteDays.map((day) => day.slice(8)).join(", ") +
            "."
          : "") +
        "</span></aside>"
      : "";
  const attention = analysis.checks.filter(
    (check) => check.tone === "attention",
  );
  const issueLinks = attention
    .map(
      (check) =>
        '<li><button class="analysis-jump" data-analysis-jump="analysis-' +
        check.id +
        '"><span>' +
        esc(check.title) +
        "</span><b>" +
        esc(check.value) +
        "</b><i>↓</i></button></li>",
    )
    .join("");
  const verdict = attention.length
    ? '<section class="analysis-verdict attention"><i>!</i><div><b>Найдено ' +
      issueCountLabel(attention.length) +
      '</b><span>Нажмите на причину — откроется точный расчёт.</span><ul class="analysis-issue-links">' +
      issueLinks +
      "</ul></div></section>"
    : '<section class="analysis-verdict"><i>✓</i><div><b>В видимых данных отклонений не найдено</b><span>Проверены числовые условия, которые можно восстановить из PDF.</span></div></section>';
  return (
    navigation +
    '<div class="analysis-mode"><b>Päästeametnik · Demineerimiskeskus</b><span>Summeeritud tööajaarvestus</span></div><section class="analysis-summary"><small>' +
    esc(currentDelta) +
    " · рабочее время в месяце</small><strong>" +
    formatAnalysisHours(analysis.calendarHours) +
    "</strong>" +
    totalParts +
    '<div class="analysis-accounting"><span>По исходному PDF: <b>' +
    formatAnalysisHours(analysis.pdfHours) +
    "</b></span>" +
    fullShifts +
    '<details><summary>Как считаются часы</summary><small>Крупное число — часы в пределах месяца: смены обрезаются по полуночи на границе месяцев, предыдущая смена учитывается, если есть её график. Полные смены — все смены, начавшиеся в месяце, целиком. Часы плановые; в ночь перехода на летнее или зимнее время суточная смена длится 23 или 25 ч.</small></details></div><div class="hours-bar" aria-label="Дневные ' +
    formatAnalysisHours(monthDayHours) +
    ", ночные " +
    formatAnalysisHours(analysis.calendarNightHours) +
    '"><i data-night="' +
    (analysis.calendarHours
      ? (analysis.calendarNightHours / analysis.calendarHours) * 100
      : 0) +
    '"></i></div><div class="hours-key"><span><i class="day-hours"></i>Дневные 06–22 <b>' +
    formatAnalysisHours(monthDayHours) +
    '</b></span><span><i class="night-hours"></i>Ночные 22–06 <b>' +
    formatAnalysisHours(analysis.calendarNightHours) +
    '</b></span></div></section><p class="analysis-context"><b>24 ч — оперативная смена.</b> Остальные отметки, обычно 8 или 12 ч, показаны как служебные рабочие дни: это могут быть обучение, учения или дни командировки. Точную причину PDF не кодирует.</p>' +
    tentative +
    metrics +
    employeeWorkload +
    salaryCard +
    boundary +
    verdict +
    '<section class="law-analysis"><header><div><small>Предварительная оценка · päästeametnik</small><h2>Служба и отдых по закону</h2></div><span>PäästeTS</span></header><p class="law-intro">Показаны только применимые к вашему графику правила. Откройте пункт, чтобы увидеть норму и расчёт простым языком.</p>' +
    analysis.checks.map(analysisRule).join("") +
    '<aside class="legal-disclaimer"><b>Важно</b><span>Расчёт предполагает, что выбранный D-номер относится к päästeametnik Demineerimiskeskus. Это справочная автоматическая оценка, не юридическое заключение. Исходный PDF и внесённые изменения не доказывают полноту табеля, фактические вызовы во время V или оценку рисков. Больничный не является автоматически предоставленным компенсирующим отдыхом.</span><a href="https://www.riigiteataja.ee/akt/P%C3%A4%C3%A4steTS" target="_blank" rel="noopener">Päästeteenistuse seadus ↗</a><a href="https://www.riigiteataja.ee/akt/ATS" target="_blank" rel="noopener">Avaliku teenistuse seadus ↗</a><small>Учтены специальные нормы PäästeTS §20 и действующая с 13.02.2026 редакция ATS §41.</small></aside></section>'
  );
}
