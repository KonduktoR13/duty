import {
  shiftLabel,
} from "./cancellation-view";
import {
  activeCancellations,
  cancellationMatches,
  cancelled,
  newCancellation,
  sameShift,
  shiftTargets,
  targetDate,
} from "./shift-cancellations";
import {
  updateHistoryView,
} from "./update-history";
import {
  bindCalendarLegend,
} from "./calendar-legend";
import {
  defaultPersonalSettings,
  type PersonalEvent,
  type PersonalSettings,
  type PayrollRecord,
} from "./personal-types";
import {
  personalPlan,
  desiredPersonalDrafts,
  personalCalendarMarks,
  wall,
} from "./personal";
import {
  openEventEditor,
  openPayrollSettings,
  bindHelp,
} from "./personal-editor";
import {
  decoratePersonalCalendar,
  activeAbsenceCard,
  activeAbsence,
  personalSummary,
  forecastView,
  openForecastDetails,
} from "./personal-view";
import {
  registerSW,
} from "virtual:pwa-register";
import {
  beginMonthSync,
  initGoogleFlow,
  removeSyncRecords,
  showGoogleSettings,
} from "./google-flow";
import {
  clearPendingImport,
  hasPendingImport,
  initImportFlow,
  onFile,
} from "./import-flow";
import {
  storage,
} from "./db";
const parsePdf = async (file: File) =>
  (await import("./parser")).parsePdf(file);
import {
  nextWork,
  intervalTime,
  tallinnWallTime,
} from "./intervals";
import {
  esc,
  icon,
  openDialog as open,
  closeDialog,
  localError,
  run,
  dialogBusy,
  countLabel,
  download,
} from "./ui";
import {
  allMarksForDelta,
  candidateForMonth,
  candidatesForMonth,
  knownDeltaNumbers,
} from "./roster";
import {
  buildCalendarDrafts,
  calendarSyncId,
  planCalendarSync,
  syncForAccount,
} from "./calendar-sync";
import {
  normalizeCalendarReminders,
} from "./calendar-reminders";
import {
  clearGoogleAccessToken,
  setGoogleLoginHint,
} from "./google-calendar";
import {
  createGoogleAccountProfileId,
} from "./google-account";
import {
  humanMonth,
} from "./schedule";
import {
  analysisView,
} from "./analysis-view";
import type {
  EmployeeWorkloadSort,
} from "./employee-workload";
import {
  DEFAULT_SALARY_SETTINGS,
  normalizeSalarySettings,
} from "./salary-calculation";
import {
  documentsView,
} from "./documents-view";
import {
  createCalendarView,
} from "./calendar-view";
import {
  settingsView,
  deltaPickerView,
  salarySettingsView,
} from "./settings-view";
import type {
  CalendarMonthSync,
  DayMark,
  CalendarMark,
  GoogleIntegrationSettings,
  MonthRecord,
  SalarySettings,
} from "./types";
import "./style.css";
import "./interaction.css";
import "./experience.css";
import "./settings.css";
import "./personal.css";

type PreparedMonthTransition = {
  calendar: HTMLElement;
  track: HTMLElement;
  current: MonthRecord;
  target: MonthRecord;
  direction: -1 | 1;
  start: number;
  end: number;
};

const app = document.querySelector<HTMLDivElement>("#app")!;
let months: MonthRecord[] = [];
let personalEvents: PersonalEvent[] = [];
let payrollRecords: PayrollRecord[] = [];
let personalSettings: PersonalSettings = defaultPersonalSettings();
function payrollContext() {
  return {
    months,
    events: personalEvents,
    records: payrollRecords,
    config: personalSettings,
    settings: salarySettings,
  };
}
const personalHost = {
  context: payrollContext,
  changed: async (date?: string) => {
    if (date) selected = date.slice(0, 7);
    await refresh();
    if (date) {
      selectedDate = date;
      section = "calendar";
      currentDelta = personalSettings.owner || currentDelta;
      render();
    }
  },
};
function beginPersonal(
  date = selectedDate ||
    (selected === todayId().slice(0, 7) ? todayId() : selected + "-01"),
  id?: string,
) {
  if (personalSettings.owner && currentDelta !== personalSettings.owner) {
    currentDelta = personalSettings.owner;
    render();
  }
  openEventEditor(
    personalHost,
    date,
    id ? personalEvents.find((e) => e.id === id) : undefined,
  );
}
function showCancellation(index: number) {
  if (!personalSettings.owner || currentDelta !== personalSettings.owner) return;
  const target = shiftTargets(months, currentDelta, personalEvents)[index];
  if (!target || cancelled(target, activeCancellations(months, personalEvents, currentDelta))) return;
  open(`<h2>Отменить ${target.kind === "home" ? "дежурство" : "смену"}?</h2><p>${esc(targetDate(target))} · ${esc(shiftLabel(target))}</p><p>Запись будет исключена из рабочего плана, часов и связанных надбавок. Отмена сама по себе не уменьшает оклад. Остальные записи дня сохранятся.</p><p>В Google событие будет удалено при следующей синхронизации с просмотром изменений. Отмену можно снять.</p><button class="primary" id="confirm-cancellation">Отменить смену</button><button id="cancel">Оставить смену</button>`);
  document.querySelector("#cancel")?.addEventListener("click", close);
  document.querySelector<HTMLButtonElement>("#confirm-cancellation")!.onclick = () => run(async () => {
    document.querySelector<HTMLButtonElement>("#confirm-cancellation")!.disabled = true;
    if (!shiftTargets(await storage.months(), currentDelta, await storage.events()).some(t => sameShift(t, target))) throw new Error("Смена изменилась. Откройте день заново.");
    if (cancelled(target, activeCancellations(await storage.months(), await storage.events(), currentDelta))) { close(); await personalHost.changed(targetDate(target)); return; }
    const cancellation = newCancellation(target, currentDelta);
    await storage.putEvent(cancellation);
    close();
    await personalHost.changed(targetDate(target));
    document.querySelector<HTMLButtonElement>(`[data-restore-shift="${cancellation.id}"]`)?.focus({ preventScroll: true });
  });
}
function showRestoreCancellation(id: string) {
  const event = personalEvents.find(e => e.id === id && e.kind === "cancel" && e.owner === currentDelta);
  if (!event?.cancellation || currentDelta !== personalSettings.owner) return;
  const targets = shiftTargets(months, currentDelta, personalEvents);
  const exists = targets.some(t => cancellationMatches(event.cancellation!.target, t, months, event.owner));
  const restore = event.cancellation.state === "active" && exists;
  const afterEvents = personalEvents.filter(e => e.id !== id);
  const before = personalPlan(months, currentDelta, personalEvents);
  const after = personalPlan(months, currentDelta, afterEvents);
  if (restore && after.conflicts.some(key => !before.conflicts.includes(key))) {
    open('<h2>Есть пересечение</h2><p>На это время добавлена другая запись. Сначала измените или удалите пересекающийся выход, затем восстановите смену.</p><button id="cancel">Понятно</button>');
    document.querySelector("#cancel")?.addEventListener("click", close);
    return;
  }
  open(`<h2>${restore ? "Восстановить смену?" : "Убрать отметку об отмене?"}</h2><p>${esc(shiftLabel(event.cancellation.target))}</p><p>${restore ? "Смена вернётся в план и расчёты. При следующей синхронизации Google будет предложено восстановить событие." : "Это уберёт только вашу отметку. Отсутствующая или изменённая смена из старого PDF не будет создана заново."}</p><button class="primary" id="confirm-restore">${restore ? "Восстановить смену" : "Убрать отметку"}</button><button id="cancel">Назад</button>`);
  document.querySelector("#cancel")?.addEventListener("click", close);
  document.querySelector<HTMLButtonElement>("#confirm-restore")!.onclick = () => run(async () => {
    await storage.removeEvent(id);
    close();
    await personalHost.changed(event.start);
    const index = shiftTargets(months, currentDelta, personalEvents).findIndex(t => cancellationMatches(event.cancellation!.target, t, months, currentDelta));
    document.querySelector<HTMLButtonElement>(index >= 0 ? `[data-cancel-shift="${index}"]` : `[data-day="${event.start}"]`)?.focus({ preventScroll: true });
  });
}
function bindPersonalActions(root: ParentNode = document) {
  root.querySelectorAll<HTMLButtonElement>("[data-cancel-shift]").forEach(button => button.onclick = () => showCancellation(Number(button.dataset.cancelShift)));
  root.querySelectorAll<HTMLButtonElement>("[data-restore-shift]").forEach(button => button.onclick = () => showRestoreCancellation(button.dataset.restoreShift!));
  root.querySelectorAll<HTMLButtonElement>("[data-cancel-day]").forEach(button => button.onclick = () => selectDay(button.dataset.cancelDay!));
  root
    .querySelectorAll<HTMLButtonElement>("[data-add-timeoff]")
    .forEach(
      (b) =>
        (b.onclick = () =>
          openEventEditor(
            personalHost,
            selectedDate || todayId(),
            undefined,
            "timeoff",
          )),
    );
  root
    .querySelectorAll<HTMLButtonElement>("[data-edit-event]")
    .forEach(
      (b) => (b.onclick = () => beginPersonal(undefined, b.dataset.editEvent)),
    );
  root.querySelectorAll<HTMLButtonElement>("[data-open-payroll]").forEach(
    (b) =>
      (b.onclick = () =>
        openPayrollSettings(personalHost, selected, () => {
          close();
          render();
        })),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-forecast-details]").forEach(
    (b) =>
      (b.onclick = () => {
        openForecastDetails(payrollContext(), b.dataset.forecastDetails!);
        bindPersonalActions(document.querySelector("#dialog")!);
      }),
  );
  bindHelp(root);
}

let selected = "";
let currentDelta = "";
let selectedDate: string | null = null;
type AppSection = "calendar" | "analysis" | "documents";
let section: AppSection = "calendar";
function close() {
  clearPendingImport();
  closeDialog();
}
let applyUpdate: ((reloadPage?: boolean) => Promise<void>) | undefined;
let serviceWorkerRegistration: ServiceWorkerRegistration | undefined;
let lastUpdateCheck = 0;
let monthTransitioning = false;
let calendarGestureActive = false;
let ignoreDayClicksUntil = 0;
// These callbacks follow the current render; document-level pointer events
// still reach them after a swipe replaces the original day button.
let cancelDayHold: () => void = () => {};
let moveDayHold: (event: PointerEvent) => void = () => {};
let legacyNeedsReimport: string[] = [];
let calendarSyncs: CalendarMonthSync[] = [];
let googleSettings: GoogleIntegrationSettings = { enabled: false };
let salarySettings: SalarySettings = DEFAULT_SALARY_SETTINGS;
let highlightSyncOffer = false;
let legendExpanded = false;
let legendMonthOnly = true;
let lastRenderedSection: AppSection = section;
let calendarMode: "grid" | "list" = "grid";
let employeeWorkloadSort: EmployeeWorkloadSort = "month";
let revisions = new Set<string>();
let deltaReturnToSettings = false;

const localDateId = (value = new Date()) =>
  [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
  ].join("-");
const todayId = () => tallinnWallTime().slice(0, 10);
const hoursText = (hours: number) => `${String(hours).replace(".", ",")} ч`;

function blankMonth(id: string): MonthRecord {
  return {
    id,
    fileName: "График не загружен",
    importedAt: 0,
    hash: "",
    shifts: [],
    deltaNumber: "",
    status: "local",
  };
}

function allMarks(): DayMark[] {
  return allMarksForDelta(months, currentDelta);
}

function groupMarks(marks: CalendarMark[]) {
  const grouped = new Map<string, CalendarMark[]>();
  for (const mark of marks)
    grouped.set(mark.date, [...(grouped.get(mark.date) || []), mark]);
  const rank: Record<DayMark["kind"], number> = {
    hours: 0,
    tentative: 1,
    home: 2,
    leave: 3,
    other: 4,
  };
  for (const values of grouped.values())
    values.sort((a, b) => rank[a.kind] - rank[b.kind]);
  return grouped;
}

function upcomingDay() {
  if (currentDelta !== personalSettings.owner || !personalEvents.length)
    return nextWork(allMarks());
  const plan = personalPlan(months, currentDelta, personalEvents);
  const time = minuteForHero();
  const future = plan.work.filter((i) => i.end > time);
  const active = future.filter((i) => i.start <= time);
  const visible = active.length
    ? active
    : future.length
      ? future.filter((i) => i.start === future[0].start)
      : [];
  return visible.length
    ? {
        active: !!active.length,
        intervals: visible.map((i) => ({
          key: i.key,
          date: wall(i.start).slice(0, 10),
          kind: i.kind,
          raw: i.raw,
          hours: (i.end - i.start) / 60,
          start: { dateTime: wall(i.start), timeZone: "Europe/Tallinn" },
          end: { dateTime: wall(i.end), timeZone: "Europe/Tallinn" },
          incomplete: !!i.incomplete,
        })),
      }
    : undefined;
}
function minuteForHero() {
  return Date.parse(tallinnWallTime() + "Z") / 60000;
}

async function refresh() {
  [personalEvents, payrollRecords] = await Promise.all([
    storage.events(),
    storage.payroll(),
  ]);
  personalSettings =
    (await storage.setting<PersonalSettings>("personalSettings")) ||
    defaultPersonalSettings();
  [months, calendarSyncs, googleSettings, salarySettings] = await Promise.all([
    storage.months(),
    storage.syncs(),
    storage
      .setting<GoogleIntegrationSettings>("googleIntegration")
      .then((value) => value || { enabled: false }),
    storage
      .setting<SalarySettings>("salarySettings")
      .then(normalizeSalarySettings),
  ]);
  employeeWorkloadSort =
    (await storage.setting<EmployeeWorkloadSort>("employeeWorkloadSort")) ===
    "total"
      ? "total"
      : "month";
  revisions = new Set(
    (
      await Promise.all(
        months.map(async (month) =>
          (await storage.revision(month.id)) ? month.id : "",
        ),
      )
    ).filter(Boolean),
  );
  if (
    !googleSettings.accountProfileId &&
    (googleSettings.enabled || calendarSyncs.length)
  ) {
    const accountProfileId = createGoogleAccountProfileId();
    googleSettings = {
      ...googleSettings,
      accountProfileId,
      lastSyncByAccount: googleSettings.lastSyncAt
        ? { [accountProfileId]: googleSettings.lastSyncAt }
        : googleSettings.lastSyncByAccount,
    };
    await storage.set("googleIntegration", googleSettings);
    const migrated: CalendarMonthSync[] = [];
    for (const sync of calendarSyncs) {
      if (sync.accountProfileId) {
        migrated.push(sync);
        continue;
      }
      const next = {
        ...sync,
        id: calendarSyncId(sync.month, sync.deltaNumber, accountProfileId),
        accountProfileId,
      };
      await storage.putSync(next);
      if (next.id !== sync.id) await storage.removeSync(sync.id);
      migrated.push(next);
    }
    calendarSyncs = migrated;
  }
  setGoogleLoginHint(
    googleSettings.enabled ? googleSettings.accountEmail : undefined,
  );
  currentDelta = (await storage.setting<string>("deltaNumber")) || currentDelta;
  let upgraded = false;
  legacyNeedsReimport = [];
  for (const month of months) {
    if (month.candidates?.length) {
      const candidates = candidatesForMonth(month);
      const changed = month.candidates.some((candidate, candidateIndex) =>
        candidate.marks.some(
          (mark, markIndex) =>
            mark !== candidates[candidateIndex].marks[markIndex],
        ),
      );
      if (changed) {
        const selectedCandidate = candidates.find(c => c.number === month.deltaNumber);
        await storage.put({ ...month, candidates, ...(selectedCandidate ? {
          marks: selectedCandidate.marks, leaveDates: selectedCandidate.leaveDates, leaveCodes: selectedCandidate.leaveCodes,
        } : {}) });
        upgraded = true;
      }
      continue;
    }
    const pdf = await storage.pdf(month.id);
    if (pdf) {
      try {
        const parsed = await parsePdf(pdf as File);
        const candidate =
          parsed.candidates.find((item) => item.number === currentDelta) ||
          parsed.candidates.find((item) => item.number === month.deltaNumber) ||
          parsed.candidates[0];
        await storage.put({
          ...month,
          rosterComplete: true,
          candidates: parsed.candidates,
          marks: candidate.marks,
          shifts: candidate.shifts,
          leaveDates: candidate.leaveDates,
          leaveCodes: candidate.leaveCodes,
        });
        upgraded = true;
        continue;
      } catch {
        legacyNeedsReimport.push(month.id);
      }
    }
    const fallback = candidatesForMonth(month);
    if (fallback.length) {
      await storage.put({
        ...month,
        candidates: fallback,
        rosterComplete: false,
      });
      upgraded = true;
    } else if (!pdf) {
      legacyNeedsReimport.push(month.id);
    }
  }
  if (upgraded) months = await storage.months();
  if (!currentDelta) {
    currentDelta = personalSettings.owner || knownDeltaNumbers(months)[0] || "";
    if (currentDelta) await storage.set("deltaNumber", currentDelta);
  }
  if (!personalSettings.owner && currentDelta) {
    personalSettings.owner = currentDelta;
    await storage.set("personalSettings", personalSettings);
  }
  if (!selected)
    selected =
      months.find((month) => month.id === todayId().slice(0, 7))?.id ||
      months[0]?.id ||
      todayId().slice(0, 7);
  selectedDate = null;
  render();
}

function render() {
  const previousWorkload =
    document.querySelector<HTMLDetailsElement>("#employee-workload");
  const workloadExpanded =
    section === "analysis" &&
    previousWorkload?.dataset.month === selected &&
    previousWorkload.open;
  const workloadExplanationExpanded =
    workloadExpanded &&
    previousWorkload?.querySelector<HTMLDetailsElement>(".workload-explanation")
      ?.open;
  const focused = document.activeElement as HTMLElement | null;
  const focusId = focused?.id;
  const focusDay = focused?.dataset.day;
  const focusAgenda = focused?.dataset.agendaDay;
  const focusSection = focused?.dataset.section;
  const previousScroll =
    document.querySelector<HTMLElement>(".app-content")?.scrollTop || 0;
  const restoreScroll = lastRenderedSection === section ? previousScroll : 0;
  lastRenderedSection = section;
  const current =
    months.find((month) => month.id === selected) || blankMonth(selected);
  const mainContent =
    section === "documents"
      ? documentsView(months, currentDelta, revisions)
      : section === "analysis"
        ? analysisView(
            current,
            months,
            currentDelta,
            salarySettings,
            employeeWorkloadSort,
            currentDelta === personalSettings.owner && personalEvents.length
              ? personalPlan(months, currentDelta, personalEvents).work.map(
                  (i) => ({
                    key: i.key,
                    date: wall(i.start).slice(0, 10),
                    kind: i.kind,
                    raw: i.raw,
                    hours: (i.end - i.start) / 60,
                    start: {
                      dateTime: wall(i.start),
                      timeZone: "Europe/Tallinn",
                    },
                    end: { dateTime: wall(i.end), timeZone: "Europe/Tallinn" },
                    incomplete: !!i.incomplete,
                  }),
                )
              : undefined,
          )
        : !months.length && !personalEvents.length
          ? welcome()
          : (renderedHero = heroHtml()) + legacyNotice() + monthView(current);
  renderedDay = todayId();
  const sectionCopy: Record<AppSection, { title: string; subtitle: string }> = {
    calendar: { title: "Мои смены", subtitle: "Только на этом устройстве" },
    analysis: { title: "Анализ месяца", subtitle: "Часы, нагрузка и отдых" },
    documents: { title: "Графики", subtitle: "Источники данных календаря" },
  };
  const copy = sectionCopy[section];
  app.innerHTML =
    '<div class="app-shell"><header><div class="header-inner"><div class="brand"><span>▣</span><div><h1>' +
    copy.title +
    "</h1><small>" +
    copy.subtitle +
    '</small></div></div><button class="icon" id="settings" aria-label="Настройки">⚙</button></div></header><main class="app-content">' +
    mainContent +
    '</main><nav class="tabs" aria-label="Разделы"><button data-section="calendar" class="' +
    (section === "calendar" ? "active" : "") +
    '">▣<span>Календарь</span></button><button data-section="analysis" class="' +
    (section === "analysis" ? "active" : "") +
    '">◔<span>Анализ</span></button><button data-section="documents" class="' +
    (section === "documents" ? "active" : "") +
    '">▤<span>Графики</span></button></nav></div><input id="file" type="file" accept="application/pdf,.pdf" hidden>';
  if (section === "calendar") {
    decoratePersonalCalendar(
      payrollContext(),
      selected,
      selectedDate,
      currentDelta,
    );
    bindCalendarLegend(legendMonthOnly, (checked) => {
      legendMonthOnly = checked;
      run(() => storage.set("legendMonthOnly", checked));
    });
  }
  if (
    section === "analysis" &&
    (!personalSettings.owner || currentDelta === personalSettings.owner) &&
    (personalEvents.length ||
      payrollRecords.length ||
      personalSettings.salaryHistory.length ||
      personalSettings.periodStart)
  ) {
    const content = document.querySelector(".app-content")!;
    if (!content.querySelector("#picker"))
      content.insertAdjacentHTML(
        "afterbegin",
        '<nav class="months"><button id="prev" aria-label="Предыдущий месяц">‹</button><button id="picker"><span>' +
          humanMonth(selected) +
          '</span></button><button id="next" aria-label="Следующий месяц">›</button></nav>',
      );
    if (!months.some((m) => m.id === selected))
      content.querySelector(".analysis-empty")?.remove();
    const summary = document.createElement("div");
    summary.innerHTML = personalSummary(payrollContext(), selected);
    const sourceSummary = content.querySelector(".analysis-summary");
    if (sourceSummary) sourceSummary.after(summary);
    else content.append(summary);
    const salary = document.createElement("div");
    salary.innerHTML = forecastView(payrollContext(), selected);
    const old = content.querySelector(".salary-forecast");
    if (personalSettings.owner) {
      if (old) old.replaceWith(salary);
      else content.append(salary);
    } else old?.remove();
  }
  if (
    section === "analysis" &&
    personalSettings.owner &&
    currentDelta !== personalSettings.owner
  )
    document.querySelector(".salary-forecast")?.remove();
  bind();
  bindPersonalActions();
  const workload =
    document.querySelector<HTMLDetailsElement>("#employee-workload");
  if (workload) {
    workload.open = Boolean(workloadExpanded);
    const explanation = workload.querySelector<HTMLDetailsElement>(
      ".workload-explanation",
    );
    if (explanation) explanation.open = Boolean(workloadExplanationExpanded);
  }
  document
    .querySelectorAll<HTMLButtonElement>("[data-section]")
    .forEach((button) => {
      if (button.dataset.section === section)
        button.setAttribute("aria-current", "page");
      button.innerHTML =
        icon(button.dataset.section!) +
        "<span>" +
        ({ calendar: "Календарь", analysis: "Анализ", documents: "Графики" }[
          button.dataset.section!
        ] || "") +
        "</span>";
    });
  const settings = document.querySelector("#settings")!;
  settings.innerHTML = icon("settings");
  document.querySelector(".brand>span")!.innerHTML = icon("calendar");
  if (currentDelta) {
    const delta = document.createElement("button");
    delta.className = "delta-chip";
    delta.id = "header-delta";
    delta.textContent = currentDelta + " ▾";
    delta.setAttribute(
      "aria-label",
      "Выбран " + currentDelta + ". Сменить номер",
    );
    delta.onclick = () => showDeltaSettings(false);
    settings.before(delta);
  }
  document
    .querySelectorAll<HTMLElement>("[data-night]")
    .forEach((bar) =>
      bar.style.setProperty("--night", bar.dataset.night + "%"),
    );
  requestAnimationFrame(() => {
    const content = document.querySelector<HTMLElement>(".app-content");
    if (content) content.scrollTop = restoreScroll;
    if (!document.querySelector("#dialog[open]")) {
      const target = focusDay
        ? document.querySelector<HTMLElement>('[data-day="' + focusDay + '"]')
        : focusAgenda
          ? document.querySelector<HTMLElement>(
              '[data-agenda-day="' + focusAgenda + '"]',
            )
          : focusSection
            ? document.querySelector<HTMLElement>(
                '[data-section="' + focusSection + '"]',
              )
            : focusId
              ? document.getElementById(focusId)
              : null;
      target?.focus({ preventScroll: true });
    }
  });
}

function welcome() {
  return '<section class="welcome"><div class="shield">⌂</div><h2>Ваш график остаётся вашим</h2><p>PDF обрабатывается прямо в браузере и сохраняется только на этом устройстве. Мы не отправляем файл, смены или Delta-номер на сервер.</p><button class="primary" id="import">Выбрать PDF-график</button><small>Поддерживаются месячные PDF Delta. Интернет для импорта не нужен после установки.</small><nav class="legal-links" aria-label="Правовая информация"><a href="privacy/" target="_blank" rel="noopener">Политика конфиденциальности</a><a href="terms/" target="_blank" rel="noopener">Условия использования</a></nav></section>';
}

function hero(upcoming: ReturnType<typeof upcomingDay>) {
  if (!upcoming)
    return '<section class="hero hero-empty"><div class="hero-copy"><p>Следующая смена</p><h2>Нет будущих смен</h2><span>Добавьте следующий PDF в разделе «Графики».</span></div></section>';
  const first = upcoming.intervals[0];
  const label = upcoming.intervals
    .map((item) =>
      item.incomplete
        ? String(item.hours).replace(".", ",") + "+ ч"
        : hoursText(item.hours),
    )
    .join(" + ");
  const description = upcoming.intervals
    .map((item) => intervalTime(item) + (item.kind === "home" ? " · дома" : ""))
    .join(" · ");
  return (
    '<button class="hero" id="hero-day" data-target-date="' +
    first.date +
    '"><div class="hero-copy"><p>' +
    (upcoming.active ? "Сейчас на смене" : "Следующая смена") +
    "</p><h2>" +
    (first.date === todayId() ? "Сегодня" : date(first.date)) +
    "</h2><span>" +
    esc(description) +
    "</span><small>Код " +
    esc(first.raw) +
    ' · время Таллина</small></div><strong class="hero-code">' +
    esc(label) +
    "</strong></button>"
  );
}

function legacyNotice() {
  if (!legacyNeedsReimport.length) return "";
  const names = legacyNeedsReimport.map(humanMonth).join(", ");
  return (
    '<aside class="legacy-notice"><b>Нужен повторный импорт PDF</b><span>Для ' +
    esc(names) +
    " старая версия не сохранила оригинал. Откройте вкладку «Графики» и загрузите PDF ещё раз, чтобы распознать LHPu, V-коды и другие отметки.</span></aside>"
  );
}

function calendarMarks() {
  return currentDelta === personalSettings.owner
    ? personalCalendarMarks(months, currentDelta, personalEvents)
    : allMarks();
}

function calendarView() {
  return createCalendarView({
    months,
    currentDelta,
    selectedDate,
    legendExpanded,
    calendarMode,
    allMarks: calendarMarks,
    groupMarks,
    todayId,
    date,
    calendarSyncCard,
  });
}
function monthView(month: MonthRecord) {
  return calendarView().monthView(month);
}
function calendarPage(
  month: MonthRecord,
  marks: Map<string, DayMark[]>,
) {
  return calendarView().calendarPage(month, marks);
}

function syncFor(month: string, deltaNumber = currentDelta) {
  return syncForAccount(
    calendarSyncs,
    month,
    deltaNumber,
    googleSettings.accountProfileId,
  );
}

function currentAccountSyncs() {
  return calendarSyncs.filter(
    (sync) => sync.accountProfileId === googleSettings.accountProfileId,
  );
}

function currentCalendarReminders() {
  return normalizeCalendarReminders(googleSettings.calendarReminders);
}

function desiredFor(month: string, deltaNumber = currentDelta) {
  const old = buildCalendarDrafts(
    month,
    deltaNumber,
    allMarksForDelta(months, deltaNumber),
  );
  const previous = Object.values(syncFor(month, deltaNumber)?.events || {}).map((e) => e.draft);
  if (deltaNumber !== personalSettings.owner) {
    return months.some((m) => m.id === month && candidateForMonth(m, deltaNumber)) ? old : previous;
  }
  return desiredPersonalDrafts(months, deltaNumber, personalEvents, month, personalSettings.syncPersonal, previous);
}

function calendarSyncCard(month: MonthRecord) {
  const sync = syncFor(month.id);
  const desired = desiredFor(month.id);
  const plan = planCalendarSync(desired, sync);
  const changed =
    plan.added.length + plan.changed.length + plan.removed.length > 0;
  let tone = "idle";
  let label = "Не синхронизирован";
  const candidateAvailable = Boolean(candidateForMonth(month, currentDelta));
  if (!navigator.onLine) {
    tone = "error";
    label = "Офлайн · синхронизация недоступна";
  } else if (!candidateAvailable && !sync?.syncedAt && !desired.length) {
    tone = "idle";
    label = `${currentDelta} не найден в этом PDF`;
  } else if (sync?.lastError === "auth") {
    tone = "auth";
    label = "Требуется авторизация";
  } else if (sync?.lastError === "offline") {
    tone = "error";
    label = "Ошибка · нет сети";
  } else if (sync?.lastError === "api") {
    tone = "error";
    label = "Ошибка Google Calendar";
  } else if (sync?.syncedAt && changed) {
    tone = "changed";
    label = "Есть изменения";
  } else if (sync?.syncedAt) {
    tone = "synced";
    label = "Синхронизирован";
  }
  const action = sync?.syncedAt
    ? changed
      ? "Посмотреть изменения"
      : "Проверить"
    : "Добавить смены";
  const details = sync?.syncedAt
    ? `D-номер ${currentDelta} · ${new Date(sync.syncedAt).toLocaleString("ru-RU")}`
    : `${countLabel(desired.length, ["подтверждённое событие", "подтверждённых события", "подтверждённых событий"])} · основной календарь`;
  const disabled =
    (!candidateAvailable && !sync?.syncedAt && !desired.length) ||
    !navigator.onLine;
  // The full card is shown only when something needs attention: unsent
  // changes, an error or a fresh import. Otherwise a compact ✓/G row remains.
  const needsAttention =
    highlightSyncOffer ||
    tone === "changed" ||
    tone === "auth" ||
    (tone === "error" && navigator.onLine) ||
    (!sync?.syncedAt && googleSettings.enabled && desired.length > 0);
  if (!needsAttention) {
    const synced = tone === "synced";
    const text = synced
      ? "Google Calendar · синхронизирован"
      : !navigator.onLine
        ? "Google Calendar · офлайн"
        : desired.length
          ? "Google Calendar · " +
            countLabel(desired.length, ["событие", "события", "событий"])
          : "Google Calendar · нет событий для отправки";
    return (
      '<button class="sync-compact ' +
      tone +
      '" id="sync-month"' +
      (disabled ? " disabled" : "") +
      ' title="' +
      esc(details) +
      '" aria-label="' +
      esc(text + ". " + details) +
      '"><i aria-hidden="true">' +
      (synced ? "✓" : "G") +
      "</i><span>" +
      esc(text) +
      "</span></button>"
    );
  }
  return (
    '<aside class="sync-card ' +
    tone +
    (highlightSyncOffer ? " suggested" : "") +
    '"><div class="sync-mark">G</div><div class="sync-copy"><b>Google Calendar</b><span class="sync-status"><i></i>' +
    label +
    '</span></div><small title="' +
    esc(details) +
    '">' +
    esc(details) +
    '</small><div class="sync-actions"><button id="sync-month"' +
    (disabled ? " disabled" : "") +
    ">" +
    action +
    "</button></div></aside>"
  );
}

function date(value: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    weekday: "short",
  }).format(new Date(value + "T12:00:00"));
}

function adjacent(direction: number) {
  const value = new Date(selected + "-01T12:00:00");
  value.setMonth(value.getMonth() + direction);
  return (
    value.getFullYear() + "-" + String(value.getMonth() + 1).padStart(2, "0")
  );
}

function bind() {
  document
    .querySelector("#add-personal")
    ?.addEventListener("click", () => beginPersonal());
  document
    .querySelector("#add-day-personal")
    ?.addEventListener("click", () => beginPersonal());
  cancelDayHold();
  let held: number | undefined, origin: { x: number; y: number } | undefined;
  let holdPointer: number | null = null;
  const cancelHold = () => {
    clearTimeout(held);
    held = undefined;
    origin = undefined;
    holdPointer = null;
  };
  cancelDayHold = cancelHold;
  moveDayHold = (event) => {
    if (
      origin &&
      event.pointerId === holdPointer &&
      Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 8
    )
      cancelHold();
  };
  document
    .querySelectorAll<HTMLElement>("[data-day],[data-agenda-day]")
    .forEach((cell) => {
      cell.addEventListener("pointerdown", (event) => {
        if (
          !event.isPrimary ||
          event.button !== 0 ||
          monthTransitioning ||
          calendarGestureActive ||
          (personalSettings.owner && currentDelta !== personalSettings.owner)
        )
          return;
        holdPointer = event.pointerId;
        origin = { x: event.clientX, y: event.clientY };
        held = window.setTimeout(() => {
          cancelHold();
          if (!cell.isConnected || monthTransitioning || calendarGestureActive)
            return;
          ignoreDayClicksUntil = Date.now() + 1000;
          beginPersonal(cell.dataset.day || cell.dataset.agendaDay);
        }, 480);
      });
    });
  bindBackups();
  document.querySelectorAll<HTMLButtonElement>("[data-restore-month]").forEach(
    (button) =>
      (button.onclick = () => {
        const id = button.dataset.restoreMonth!;
        open(
          "<h2>Вернуть предыдущий график?</h2><p>" +
            humanMonth(id) +
            '. События Google пока не изменятся. Личные отмены будут сверены с возвращённым графиком; ранее завершённая отмена не возобновится автоматически. После возврата проверьте дни с отметкой ! и синхронизацию.</p><button class="primary" id="confirm-revision">Вернуть предыдущую версию</button><button id="cancel">Отмена</button>',
        );
        document.querySelector("#cancel")?.addEventListener("click", close);
        document
          .querySelector("#confirm-revision")
          ?.addEventListener("click", () =>
            run(async () => {
              await storage.restoreRevision(id);
              close();
              await refresh();
            }),
          );
      }),
  );
  document.querySelector("#today")?.addEventListener("click", () => {
    selected = todayId().slice(0, 7);
    selectedDate = null;
    render();
  });
  bindHero();
  document.querySelector("#grid-mode")?.addEventListener("click", () => {
    calendarMode = "grid";
    render();
    run(() => storage.set("calendarMode", calendarMode));
  });
  document.querySelector("#list-mode")?.addEventListener("click", () => {
    calendarMode = "list";
    render();
    run(() => storage.set("calendarMode", calendarMode));
  });
  document
    .querySelectorAll<HTMLElement>("[data-agenda-day]")
    .forEach(
      (button) => (button.onclick = () => selectDay(button.dataset.agendaDay!)),
    );
  document
    .querySelector("#import")
    ?.addEventListener("click", () =>
      document.querySelector<HTMLInputElement>("#file")!.click(),
    );
  document.querySelector("#file")?.addEventListener("change", onFile);
  document
    .querySelector("#prev")
    ?.addEventListener("click", () => moveMonth(-1));
  document
    .querySelector("#next")
    ?.addEventListener("click", () => moveMonth(1));
  document.querySelector("#picker")?.addEventListener("click", showMonths);
  document.querySelector("#settings")?.addEventListener("click", showSettings);
  document
    .querySelector("#analysis-salary-settings")
    ?.addEventListener("click", () => showSalarySettings(true));
  document.querySelectorAll<HTMLButtonElement>("[data-workload-sort]").forEach(
    (button) =>
      (button.onclick = () => {
        const sort =
          button.dataset.workloadSort === "total" ? "total" : "month";
        if (sort === employeeWorkloadSort) return;
        run(async () => {
          await storage.set("employeeWorkloadSort", sort);
          employeeWorkloadSort = sort;
          render();
        });
      }),
  );
  document
    .querySelector("#sync-month")
    ?.addEventListener("click", () => void beginMonthSync(selected));
  document
    .querySelector("#legend-toggle")
    ?.addEventListener("click", (event) => {
      legendExpanded = !legendExpanded;
      const button = event.currentTarget as HTMLButtonElement;
      button.setAttribute("aria-expanded", String(legendExpanded));
      const legend = document.querySelector<HTMLElement>("#calendar-legend");
      legend?.classList.toggle("expanded", legendExpanded);
      legend?.toggleAttribute("inert", !legendExpanded);
      if (legendExpanded)
        window.setTimeout(() => {
          const content = legend?.closest<HTMLElement>(".app-content");
          if (!content || !legend) return;
          const overflow =
            legend.getBoundingClientRect().bottom -
            content.getBoundingClientRect().bottom +
            10;
          if (overflow > 0)
            content.scrollTo({
              top: content.scrollTop + overflow,
              behavior: "smooth",
            });
        }, 330);
    });
  document.querySelectorAll<HTMLButtonElement>("[data-section]").forEach(
    (button) =>
      (button.onclick = () => {
        section = button.dataset.section as AppSection;
        selectedDate = null;
        render();
      }),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-analysis-jump]").forEach(
    (button) =>
      (button.onclick = () => {
        const target = document.getElementById(
          button.dataset.analysisJump!,
        ) as HTMLDetailsElement | null;
        if (!target) return;
        target.open = true;
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        target.classList.add("analysis-focus");
        window.setTimeout(
          () => target.classList.remove("analysis-focus"),
          1200,
        );
      }),
  );
  document.querySelectorAll<HTMLElement>("[data-open-pdf]").forEach((item) => {
    const open = () => {
      const popup = window.open("", "_blank");
      if (popup) popup.opener = null;
      void openPdf(item.dataset.openPdf!, popup);
    };
    item.onclick = open;
    item.onkeydown = (event) => {
      if (
        (event.key === "Enter" || event.key === " ") &&
        !(
          event.target instanceof Element &&
          event.target.closest("[data-delete-month],[data-download-pdf]")
        )
      ) {
        event.preventDefault();
        open();
      }
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-download-pdf]").forEach(
    (button) =>
      (button.onclick = (event) => {
        event.stopPropagation();
        run(() => downloadPdf(button.dataset.downloadPdf!));
      }),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-delete-month]").forEach(
    (button) =>
      (button.onclick = async (event) => {
        event.stopPropagation();
        await deleteLocalMonth(button.dataset.deleteMonth!);
      }),
  );
  const calendar = document.querySelector<HTMLElement>("#calendar");
  calendar?.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLElement) || !event.target.dataset.day)
      return;
    const movement: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    if (!(event.key in movement)) return;
    event.preventDefault();
    const day = new Date(event.target.dataset.day + "T12:00:00");
    day.setDate(day.getDate() + movement[event.key]);
    const key = localDateId(day);
    if (key.slice(0, 7) !== selected) {
      selected = key.slice(0, 7);
      selectedDate = null;
      render();
    }
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-day="' + key + '"]')?.focus(),
    );
  });
  calendar?.addEventListener("click", (event) => {
    if (Date.now() < ignoreDayClicksUntil || !(event.target instanceof Element))
      return;
    const button = event.target.closest<HTMLButtonElement>("[data-day]");
    if (button) selectDay(button.dataset.day!);
  });
  document
    .querySelector("#detail-close")
    ?.addEventListener("click", closeDayDetails, { once: true });
  enableCalendarSwipe();
}

function bindHero() {
  document.querySelector("#hero-day")?.addEventListener("click", (event) => {
    selectedDate = (event.currentTarget as HTMLElement).dataset.targetDate!;
    selected = selectedDate.slice(0, 7);
    render();
  });
}

function selectDay(value: string) {
  if (
    monthTransitioning ||
    calendarGestureActive ||
    Date.now() < ignoreDayClicksUntil
  )
    return;
  if (selectedDate === value) {
    closeDayDetails();
    return;
  }
  selectedDate = value;
  render();
}

function closeDayDetails() {
  const card = document.querySelector<HTMLElement>("#shift-details");
  const button = document.querySelector<HTMLButtonElement>("#detail-close");
  if (!selectedDate || !card) return;
  const returnDate = selectedDate;
  ignoreDayClicksUntil = Date.now() + 650;
  button?.setAttribute("disabled", "");
  card.classList.add("closing");
  window.setTimeout(() => {
    selectedDate = null;
    render();
    document
      .querySelector<HTMLElement>(
        '[data-day="' +
          returnDate +
          '"],[data-agenda-day="' +
          returnDate +
          '"]',
      )
      ?.focus({ preventScroll: true });
  }, 420);
}

function prepareMonthTransition(
  direction: -1 | 1,
): PreparedMonthTransition | null {
  const calendar = document.querySelector<HTMLElement>("#calendar");
  const track = document.querySelector<HTMLElement>("#calendar-track");
  if (!calendar || !track || !selected) return null;
  const current =
    months.find((month) => month.id === selected) || blankMonth(selected);
  const target =
    months.find((month) => month.id === adjacent(direction)) ||
    blankMonth(adjacent(direction));
  const marksByDate = groupMarks(calendarMarks());
  const start = direction > 0 ? 0 : -50;
  const end = direction > 0 ? -50 : 0;
  track.classList.remove("animating");
  track.innerHTML =
    direction > 0
      ? calendarPage(current, marksByDate) + calendarPage(target, marksByDate)
      : calendarPage(target, marksByDate) + calendarPage(current, marksByDate);
  track.style.transform = `translateX(${start}%)`;
  return { calendar, track, current, target, direction, start, end };
}

function animateMonthTitle(target: MonthRecord, direction: -1 | 1) {
  const picker = document.querySelector<HTMLButtonElement>("#picker");
  if (!picker) return;
  picker.disabled = true;
  picker.className =
    "month-title-transition " + (direction > 0 ? "to-next" : "to-prev");
  picker.innerHTML =
    '<span class="month-title-old">' +
    humanMonth(selected) +
    '</span><span class="month-title-new">' +
    humanMonth(target.id) +
    "</span>";
  requestAnimationFrame(() => picker.classList.add("running"));
}

function setMonthNavigationDisabled(value: boolean) {
  document
    .querySelectorAll<HTMLButtonElement>("#prev,#next,#picker,#today")
    .forEach((button) => {
      button.disabled = value;
    });
}

function commitMonthTransition(prepared: PreparedMonthTransition) {
  if (monthTransitioning) return;
  monthTransitioning = true;
  calendarGestureActive = false;
  selectedDate = null;
  ignoreDayClicksUntil = Date.now() + 500;
  document.querySelector("#shift-details")?.remove();
  prepared.calendar.classList.remove("dragging");
  prepared.calendar.classList.add("is-transitioning");
  setMonthNavigationDisabled(true);
  animateMonthTitle(prepared.target, prepared.direction);
  // Flush the starting transform before enabling the transition. This makes
  // arrow navigation animate just as reliably as an already-dragged track.
  void prepared.track.offsetWidth;
  let complete = false;
  const finish = () => {
    if (complete) return;
    complete = true;
    selected = prepared.target.id;
    monthTransitioning = false;
    render();
  };
  prepared.track.addEventListener(
    "transitionend",
    (event) => {
      if (event.target === prepared.track && event.propertyName === "transform")
        finish();
    },
    { once: true },
  );
  requestAnimationFrame(() => {
    prepared.track.classList.add("animating");
    prepared.track.style.transform = `translateX(${prepared.end}%)`;
  });
  window.setTimeout(finish, 650);
}

function cancelMonthTransition(prepared: PreparedMonthTransition) {
  monthTransitioning = true;
  calendarGestureActive = false;
  prepared.calendar.classList.remove("dragging");
  setMonthNavigationDisabled(true);
  let complete = false;
  const finish = () => {
    if (complete) return;
    complete = true;
    prepared.track.classList.remove("animating");
    prepared.track.style.transform = "";
    monthTransitioning = false;
    // The drag replaced day nodes. Re-render to restore their hold handlers
    // and personal markers, including when the month stays the same.
    render();
  };
  prepared.track.addEventListener(
    "transitionend",
    (event) => {
      if (event.target === prepared.track && event.propertyName === "transform")
        finish();
    },
    { once: true },
  );
  requestAnimationFrame(() => {
    prepared.track.classList.add("animating");
    prepared.track.style.transform = `translateX(${prepared.start}%)`;
  });
  window.setTimeout(finish, 650);
}

function moveMonth(direction: -1 | 1) {
  if (monthTransitioning || calendarGestureActive) return;
  const prepared = prepareMonthTransition(direction);
  if (prepared) commitMonthTransition(prepared);
  else {
    selected = adjacent(direction);
    selectedDate = null;
    render();
  }
}

function enableCalendarSwipe() {
  const calendar = document.querySelector<HTMLElement>("#calendar");
  const viewport = document.querySelector<HTMLElement>("#calendar-viewport");
  if (!calendar || !viewport) return;
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let startAt = 0;
  let lastX = 0;
  let horizontal = false;
  let prepared: PreparedMonthTransition | null = null;

  const release = (event: PointerEvent) => {
    if (pointerId !== event.pointerId) return false;
    if (calendar.hasPointerCapture(event.pointerId))
      calendar.releasePointerCapture(event.pointerId);
    pointerId = null;
    return true;
  };
  calendar.addEventListener("pointerdown", (event) => {
    if (monthTransitioning || !event.isPrimary || event.button !== 0) return;
    pointerId = event.pointerId;
    startX = lastX = event.clientX;
    startY = event.clientY;
    startAt = event.timeStamp;
    horizontal = false;
    prepared = null;
  });
  calendar.addEventListener("pointermove", (event) => {
    if (pointerId !== event.pointerId || monthTransitioning) return;
    lastX = event.clientX;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!horizontal && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
      cancelDayHold();
      horizontal = true;
      calendar.setPointerCapture(event.pointerId);
      const direction = dx < 0 ? 1 : -1;
      prepared = prepareMonthTransition(direction);
      if (prepared) {
        calendarGestureActive = true;
        calendar.classList.add("dragging");
      }
    }
    if (!horizontal || !prepared) return;
    event.preventDefault();
    const width = Math.max(1, viewport.clientWidth);
    const distance = Math.max(0, prepared.direction > 0 ? -dx : dx);
    const progress = Math.min(1, distance / width);
    const offset =
      prepared.direction > 0 ? -50 * progress : -50 + 50 * progress;
    prepared.track.style.transform = `translateX(${offset}%)`;
  });
  const finish = (event: PointerEvent) => {
    if (!release(event)) return;
    if (!prepared) return;
    const dx =
      (event.type === "pointercancel" ? lastX : event.clientX) - startX;
    const width = Math.max(1, viewport.clientWidth);
    const distance = Math.max(0, prepared.direction > 0 ? -dx : dx);
    const velocity = distance / Math.max(1, event.timeStamp - startAt);
    ignoreDayClicksUntil = Date.now() + 350;
    if (
      event.type !== "pointercancel" &&
      (distance >= width * 0.24 || (distance > 20 && velocity > 0.55))
    )
      commitMonthTransition(prepared);
    else cancelMonthTransition(prepared);
    prepared = null;
  };
  calendar.addEventListener("pointerup", finish);
  calendar.addEventListener("pointercancel", finish);
}

function showMonths() {
  const pickerMonths = [
    ...new Set([
      ...months.map((m) => m.id),
      ...personalEvents.flatMap((e) => [
        e.start.slice(0, 7),
        (e.end || e.start).slice(0, 7),
      ]),
      selected,
    ]),
  ]
    .sort()
    .reverse()
    .map((id) => months.find((m) => m.id === id) || blankMonth(id));
  const choices = pickerMonths
    .map(
      (month) =>
        '<button class="choice" data-month="' +
        month.id +
        '"><b>' +
        humanMonth(month.id) +
        "</b><span>" +
        esc(month.fileName) +
        " · " +
        countLabel(candidateForMonth(month, currentDelta)?.shifts.length || 0, [
          "подтверждённая отметка",
          "подтверждённые отметки",
          "подтверждённых отметок",
        ]) +
        " для " +
        esc(currentDelta) +
        "</span></button>",
    )
    .join("");
  open(
    '<h2>Загруженные месяцы</h2><div class="choices">' +
      choices +
      '</div><button class="primary" id="close">Закрыть</button>',
  );
  document.querySelectorAll<HTMLElement>("[data-month]").forEach((item) =>
    item.addEventListener("click", () => {
      selected = item.dataset.month!;
      selectedDate = null;
      close();
      render();
    }),
  );
  document.querySelector("#close")!.addEventListener("click", close);
}

function bindBackups() {
  document.querySelector("#export-backup")?.addEventListener("click", () =>
    run(async () => {
      await (await import("./backup")).exportBackup();
    }),
  );
  document.querySelector("#import-backup")?.addEventListener("click", () =>
    run(async () => {
      (await import("./backup")).chooseBackup(async () => {
        currentDelta = "";
        selected = "";
        await start();
      });
    }),
  );
}

function showSettings() {
  const tracked = currentAccountSyncs().reduce(
    (sum, sync) => sum + Object.keys(sync.events).length,
    0,
  );
  const trackedAcrossAccounts = calendarSyncs.reduce(
    (sum, sync) => sum + Object.keys(sync.events).length,
    0,
  );
  const googleLabel = googleSettings.enabled
    ? `${googleSettings.accountEmail || "аккаунт определяется"} · Подключено`
    : "Не подключено";
  const accountLastSync = googleSettings.accountProfileId
    ? googleSettings.lastSyncByAccount?.[googleSettings.accountProfileId]
    : undefined;
  const lastSync = accountLastSync
    ? "Последняя синхронизация: " +
      new Date(accountLastSync).toLocaleString("ru-RU")
    : "Синхронизаций ещё не было";
  open(
    settingsView({
      delta: currentDelta,
      googleLabel,
      lastSync,
      tracked,
      salary: salarySettings,
    }),
    "settings",
  );
  const salaryGroup = document.querySelector(
    "#salary-settings-title",
  )?.parentElement;
  if (salaryGroup) {
    const b = document.createElement("button");
    b.className = "settings-row";
    b.innerHTML =
      "<span><b>Периоды и начисления</b><small>Мой D-номер, отпускные, пособия и история</small></span><i>›</i>";
    b.onclick = () => openPayrollSettings(personalHost, selected, showSettings);
    salaryGroup.append(b);
  }
  document.querySelector("#close")?.addEventListener("click", close);
  document.querySelector("#updates-settings")?.addEventListener("click", showUpdateHistory);
  const storageStatus = document.querySelector<HTMLElement>(
    "#dialog .storage-status",
  )!;
  bindBackups();
  void import("./backup")
    .then((backup) => backup.storageDescription())
    .then((text) => {
      storageStatus.textContent = text;
    })
    .catch(() => {
      storageStatus.textContent =
        "Не удалось определить занятое место. Сохранённые графики доступны.";
    });
  document
    .querySelector("#delta-settings")
    ?.addEventListener("click", () => showDeltaSettings(true));
  document
    .querySelector("#google-settings")
    ?.addEventListener("click", showGoogleSettings);
  document
    .querySelector("#salary-settings")
    ?.addEventListener("click", () => showSalarySettings(false));
  document.querySelector("#wipe")?.addEventListener("click", () => {
    const warning = trackedAcrossAccounts
      ? '<aside class="sync-warning"><b>События Google Calendar останутся</b><span>Если они больше не нужны, сначала удалите их через настройки соответствующего Google-аккаунта.</span></aside>'
      : "";
    confirmDialog({
      title: "Удалить все данные?",
      body:
        "<p>Все локальные PDF, графики, записи и настройки будут удалены с этого устройства. Перед удалением можно сохранить резервную копию.</p>" +
        warning,
      confirm: "Удалить всё",
      onConfirm: async () => {
        await storage.clear();
        currentDelta = "";
        googleSettings = { enabled: false };
        clearGoogleAccessToken();
        setGoogleLoginHint(undefined);
        close();
        await refresh();
      },
      onCancel: showSettings,
    });
  });
}

function showUpdateHistory() {
  const scroll = document.querySelector("#dialog .dialog-content")?.scrollTop || 0;
  open(updateHistoryView(), "settings");
  document.querySelector("#updates-close")?.addEventListener("click", close);
  document.querySelector("#updates-back")?.addEventListener("click", () => {
    showSettings();
    requestAnimationFrame(() => {
      const content = document.querySelector("#dialog .dialog-content");
      if (content) content.scrollTop = scroll;
      document.querySelector<HTMLElement>("#updates-settings")?.focus({ preventScroll: true });
    });
  });
}

function showSalarySettings(fromAnalysis: boolean) {
  const previousSalary = { ...salarySettings };
  open(salarySettingsView(salarySettings, fromAnalysis), "settings");
  const enabled = document.querySelector<HTMLInputElement>(
    "#replacement-enabled",
  )!;
  const percentRow = document.querySelector<HTMLElement>(
    "#replacement-percent-row",
  )!;
  const vacationEnabled =
    document.querySelector<HTMLInputElement>("#vacation-enabled")!;
  const vacationRateRow =
    document.querySelector<HTMLElement>("#vacation-rate-row")!;
  enabled.addEventListener("change", () => {
    percentRow.hidden = !enabled.checked;
  });
  vacationEnabled.addEventListener("change", () => {
    vacationRateRow.hidden = !vacationEnabled.checked;
  });
  document
    .querySelector("#salary-back")
    ?.addEventListener("click", () =>
      fromAnalysis ? close() : showSettings(),
    );
  document
    .querySelector<HTMLFormElement>("#salary-form")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      const baseSalary = Number(
        document
          .querySelector<HTMLInputElement>("#base-salary")!
          .value.replace(",", "."),
      );
      const replacementPercent = Number(
        document
          .querySelector<HTMLInputElement>("#replacement-percent")!
          .value.replace(",", "."),
      );
      const number = (id: string) =>
        Number(
          document
            .querySelector<HTMLInputElement>("#" + id)!
            .value.replace(",", "."),
        );
      const vacationDailyRate = number("vacation-rate");
      if (
        !(baseSalary > 0) ||
        !(replacementPercent >= 0) ||
        !(vacationDailyRate >= 0)
      )
        return;
      salarySettings = normalizeSalarySettings({
        baseSalary,
        replacementEnabled: enabled.checked,
        replacementPercent,
        vacationEnabled: vacationEnabled.checked,
        vacationDailyRate,
        incomeTaxPercent: number("income-tax-percent"),
        taxFreeAllowance: number("tax-free-allowance"),
        unemploymentPercent: number("unemployment-percent"),
        fundedPensionPercent: number("funded-pension-percent"),
        homeDutyPercent: number("home-duty-percent"),
      });
      const effective =
        document.querySelector<HTMLInputElement>("#salary-effective")!.value;
      run(async () => {
        if (!personalSettings.salaryHistory.length)
          personalSettings.salaryHistory.push({
            from: "2000-01-01",
            baseSalary: previousSalary.baseSalary,
            replacementEnabled: previousSalary.replacementEnabled,
            replacementPercent: previousSalary.replacementPercent,
          });
        personalSettings.salaryHistory = personalSettings.salaryHistory.filter(
          (h) => h.from !== effective,
        );
        personalSettings.salaryHistory.push({
          from: effective,
          baseSalary: salarySettings.baseSalary,
          replacementEnabled: salarySettings.replacementEnabled,
          replacementPercent: salarySettings.replacementPercent,
        });
        await storage.saveSalarySettings(personalSettings, salarySettings);
        close();
        render();
        if (!fromAnalysis) showSettings();
      });
    });
}

function showDeltaSettings(fromSettings = deltaReturnToSettings) {
  deltaReturnToSettings = fromSettings;
  open(
    deltaPickerView(knownDeltaNumbers(months), currentDelta, fromSettings),
    "picker",
  );
  document
    .querySelector("#cancel")
    ?.addEventListener("click", finishDeltaSelection);
  document
    .querySelectorAll<HTMLButtonElement>("[data-select-delta]")
    .forEach((button) =>
      button.addEventListener("click", () => {
        document
          .querySelectorAll<HTMLButtonElement>("[data-select-delta]")
          .forEach((choice) => (choice.disabled = true));
        run(() => proposeDeltaSwitch(button.dataset.selectDelta!));
      }),
    );
}

function finishDeltaSelection() {
  if (deltaReturnToSettings) showSettings();
  else close();
}

async function proposeDeltaSwitch(nextDelta: string) {
  if (nextDelta === currentDelta) {
    finishDeltaSelection();
    return;
  }
  const oldDelta = currentDelta;
  const oldSyncs = currentAccountSyncs().filter(
    (sync) => sync.deltaNumber === oldDelta && Object.keys(sync.events).length,
  );
  if (!oldSyncs.length) {
    await applyDeltaSwitch(nextDelta);
    return;
  }
  const eventCount = oldSyncs.reduce(
    (sum, sync) => sum + Object.keys(sync.events).length,
    0,
  );
  open(
    "<h2>" +
      esc(oldDelta) +
      " уже синхронизирован</h2><p>В Google Calendar отслеживается событий: " +
      eventCount +
      ". Они не будут смешаны с " +
      esc(nextDelta) +
      '.</p><button class="primary" id="keep-and-switch">Сменить D-номер, события оставить</button><button class="danger" id="remove-and-switch">Удалить события ' +
      esc(oldDelta) +
      ' из Google</button><button id="cancel">Отмена</button>',
  );
  document
    .querySelector("#cancel")
    ?.addEventListener("click", () => showDeltaSettings());
  document
    .querySelector("#keep-and-switch")
    ?.addEventListener("click", () => void applyDeltaSwitch(nextDelta));
  document
    .querySelector("#remove-and-switch")
    ?.addEventListener(
      "click",
      () => void removeSyncRecords(oldSyncs, () => applyDeltaSwitch(nextDelta)),
    );
}

async function applyDeltaSwitch(nextDelta: string) {
  await storage.set("deltaNumber", nextDelta);
  currentDelta = nextDelta;
  selectedDate = null;
  close();
  render();
  if (deltaReturnToSettings) showSettings();
}

async function deleteLocalMonth(id: string) {
  const syncRecords = currentAccountSyncs().filter(
    (sync) => sync.month === id && Object.keys(sync.events).length,
  );
  const removeLocal = async () => {
    await storage.remove(id);
  };
  if (!syncRecords.length) {
    confirmDialog({
      title: "Удалить " + humanMonth(id) + "?",
      body: "<p>Исходный PDF в папке устройства не удаляется. Ваши записи, отпуск, больничные и история сохранятся; зависимые расчёты станут менее точными.</p>",
      confirm: "Удалить график",
      onConfirm: async () => {
        await removeLocal();
        close();
        await refresh();
      },
    });
    return;
  }
  const count = syncRecords.reduce(
    (sum, sync) => sum + Object.keys(sync.events).length,
    0,
  );
  open(
    "<h2>Месяц синхронизирован</h2><p>В Google Calendar отслеживается событий: " +
      count +
      '. Исходный PDF вне приложения не удаляется.</p><button class="primary" id="local-only">Удалить только локально</button><button class="danger" id="local-and-google">Удалить также события Google</button><button id="cancel">Отмена</button>',
  );
  document.querySelector("#cancel")?.addEventListener("click", close);
  document.querySelector("#local-only")?.addEventListener("click", async () => {
    await removeLocal();
    close();
    await refresh();
  });
  document
    .querySelector("#local-and-google")
    ?.addEventListener(
      "click",
      () => void removeSyncRecords(syncRecords, removeLocal),
    );
}

function confirmDialog(options: {
  title: string;
  body: string;
  confirm: string;
  onConfirm: () => Promise<void>;
  onCancel?: () => void;
}) {
  open(
    "<h2>" +
      esc(options.title) +
      "</h2>" +
      options.body +
      '<button class="danger" id="confirm-danger">' +
      esc(options.confirm) +
      '</button><button id="cancel" autofocus>Отмена</button>',
  );
  document
    .querySelector("#cancel")
    ?.addEventListener("click", options.onCancel || close);
  document
    .querySelector<HTMLButtonElement>("#confirm-danger")
    ?.addEventListener("click", (event) => {
      (event.currentTarget as HTMLButtonElement).disabled = true;
      run(options.onConfirm);
    });
}

// Android Chrome often downloads a blob: PDF instead of showing it in a new
// tab, so the documents list also offers an explicit download with its name.
async function downloadPdf(id: string) {
  const pdf = await storage.pdf(id);
  if (!pdf) {
    await openPdf(id);
    return;
  }
  const month = months.find((item) => item.id === id);
  const name = month?.fileName?.toLowerCase().endsWith(".pdf")
    ? month.fileName
    : `grafik-${id}.pdf`;
  download(pdf, name);
}

async function openPdf(id: string, popup: Window | null = null) {
  const pdf = await storage.pdf(id);
  if (!pdf) {
    popup?.close();
    open(
      '<h2>Оригинал недоступен</h2><p>Этот месяц был импортирован до обновления приложения, когда PDF ещё не сохранялся. Импортируйте исходный файл повторно.</p><button class="primary" id="close">Понятно</button>',
    );
    document.querySelector("#close")!.addEventListener("click", close);
    return;
  }
  const url = URL.createObjectURL(pdf);
  if (popup) popup.location.href = url;
  else window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function offerUpdate() {
  if (document.querySelector("#update-notice")) return;
  const notice = document.createElement("aside");
  notice.id = "update-notice";
  notice.setAttribute("role", "status");
  notice.innerHTML =
    '<div><b>Доступна новая версия</b><span>Ваши сохранённые графики останутся на устройстве.</span></div><button class="primary">Перезапустить</button>';
  notice.querySelector("button")!.addEventListener("click", async () => {
    if (dialogBusy() || hasPendingImport() || document.querySelector("#dialog[open]")) {
      notice.querySelector("span")!.textContent =
        "Сначала завершите действие и закройте диалог.";
      return;
    }
    const button = notice.querySelector("button") as HTMLButtonElement;
    button.disabled = true;
    button.textContent = "Обновляем…";
    await applyUpdate?.(true);
  });
  document.body.append(notice);
}

function checkForUpdate() {
  if (
    !serviceWorkerRegistration ||
    !navigator.onLine ||
    document.hidden ||
    Date.now() - lastUpdateCheck < 60_000
  )
    return;
  lastUpdateCheck = Date.now();
  void serviceWorkerRegistration.update().catch(() => {
    /* Retry on the next check; local data stays available. */
  });
}

// Minute updates touch only the next-shift block; a full render (which resets
// gestures, open sections and focus) happens only when the date changes.
let renderedDay = "";
let renderedHero = "";
function heroHtml() {
  return currentDelta === personalSettings.owner &&
    activeAbsence(payrollContext())
    ? activeAbsenceCard(payrollContext())
    : hero(upcomingDay());
}
function clockTick() {
  if (
    document.hidden ||
    document.querySelector("#dialog[open]") ||
    monthTransitioning ||
    calendarGestureActive
  )
    return;
  if (todayId() !== renderedDay) {
    render();
    return;
  }
  if (section !== "calendar") return;
  const current = document.querySelector<HTMLElement>(
    ".app-content > .hero, .app-content > .active-absence",
  );
  if (!current) return;
  const next = heroHtml();
  if (next === renderedHero) return;
  const holder = document.createElement("div");
  holder.innerHTML = next;
  const element = holder.firstElementChild as HTMLElement | null;
  if (!element) return;
  const hadFocus = current.contains(document.activeElement);
  current.replaceWith(element);
  renderedHero = next;
  bindHero();
  bindPersonalActions(element);
  if (hadFocus) element.focus({ preventScroll: true });
}

applyUpdate = registerSW({
  onNeedRefresh: offerUpdate,
  onRegisteredSW(_url, registration) {
    serviceWorkerRegistration = registration;
  },
});
setInterval(checkForUpdate, 60 * 60_000);
document.addEventListener("visibilitychange", () => {
  checkForUpdate();
  clockTick();
});
function networkChanged() {
  if (document.querySelector("#dialog[open]")) {
    const dialog = document.querySelector("#dialog")!;
    let status = dialog.querySelector<HTMLElement>(".network-status");
    if (!status) {
      status = document.createElement("p");
      status.className = "network-status";
      status.setAttribute("role", "status");
      (dialog.querySelector(".dialog-content") || dialog).append(status);
    }
    status.textContent = navigator.onLine
      ? "Соединение восстановлено."
      : "Нет сети. Локальные данные доступны.";
  } else render();
}
window.addEventListener("online", () => {
  networkChanged();
  checkForUpdate();
});
document.addEventListener("keydown", (event) => {
  if (
    event.key === "Escape" &&
    selectedDate &&
    !document.querySelector("#dialog[open]")
  )
    closeDayDetails();
});
document.addEventListener(
  "cancel",
  () => {
    if (!dialogBusy()) clearPendingImport();
  },
  true,
);
for (const type of [
  "pointerdown",
  "pointerup",
  "pointercancel",
  "lostpointercapture",
] as const)
  document.addEventListener(type, () => cancelDayHold(), {
    capture: true,
    passive: true,
  });
document.addEventListener("pointermove", (event) => moveDayHold(event), {
  capture: true,
  passive: true,
});
window.addEventListener("blur", () => cancelDayHold());
window.addEventListener("offline", networkChanged);
window.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  localError(event.reason);
});
window.addEventListener("beforeunload", (event) => {
  if (dialogBusy() || document.querySelector('[data-personal-editor="true"]')) {
    event.preventDefault();
    event.returnValue = "";
  }
});
const flowHost = {
  get months() {
    return months;
  },
  get personalEvents() {
    return personalEvents;
  },
  get googleSettings() {
    return googleSettings;
  },
  set googleSettings(value: GoogleIntegrationSettings) {
    googleSettings = value;
  },
  get calendarSyncs() {
    return calendarSyncs;
  },
  set calendarSyncs(value: CalendarMonthSync[]) {
    calendarSyncs = value;
  },
  get currentDelta() {
    return currentDelta;
  },
  set currentDelta(value: string) {
    currentDelta = value;
  },
  get selected() {
    return selected;
  },
  set selected(value: string) {
    selected = value;
  },
  get selectedDate() {
    return selectedDate;
  },
  set selectedDate(value: string | null) {
    selectedDate = value;
  },
  get highlightSyncOffer() {
    return highlightSyncOffer;
  },
  set highlightSyncOffer(value: boolean) {
    highlightSyncOffer = value;
  },
  blankMonth,
  currentAccountSyncs,
  currentCalendarReminders,
  syncFor,
  desiredFor,
  date,
  refresh,
  render,
  close,
  showSettings,
};
initGoogleFlow(flowHost);
initImportFlow(flowHost);

async function start() {
  try {
    calendarMode =
      (await storage.setting<"grid" | "list">("calendarMode")) === "list"
        ? "list"
        : "grid";
    legendMonthOnly = (await storage.setting<boolean>("legendMonthOnly")) !== false;
    await refresh();
  } catch (error) {
    app.innerHTML =
      '<section class="welcome"><h1>Не удалось открыть данные</h1><p>Проверьте доступ к хранилищу браузера и свободное место. Данные не удалены.</p><button class="primary" id="retry-start">Повторить</button></section>';
    document
      .querySelector("#retry-start")
      ?.addEventListener("click", () => void start());
    localError(error);
  }
}
void start();
setInterval(clockTick, 60_000);
