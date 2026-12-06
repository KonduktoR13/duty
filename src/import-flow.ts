import {
  cancellationStatus,
  shiftLabel,
} from "./cancellation-view";
import {
  reconcileCancellations,
  shiftTargets,
} from "./shift-cancellations";
import {
  type PersonalEvent,
} from "./personal-types";
import {
  storage,
} from "./db";
import {
  beginMonthSync,
  removeSyncRecords,
} from "./google-flow";
import type {
  CalendarEventDraft,
} from "./types";
import {
  esc,
  openDialog as open,
  run,
  countLabel,
} from "./ui";
import {
  isWorkMark,
} from "./roster";
import {
  planCalendarSync,
  syncSummary,
} from "./calendar-sync";
import {
  humanMonth,
} from "./schedule";
import {
  importReview,
} from "./import-review";
import type {
  CalendarMonthSync,
  Candidate,
  MonthRecord,
  ParsedSchedule,
} from "./types";
const parsePdf = async (file: File) =>
  (await import("./parser")).parsePdf(file);

export type ImportFlowHost = {
  months: MonthRecord[];
  personalEvents: PersonalEvent[];
  currentDelta: string;
  selected: string;
  selectedDate: string | null;
  highlightSyncOffer: boolean;
  blankMonth(id: string): MonthRecord;
  currentAccountSyncs(): CalendarMonthSync[];
  syncFor(month: string, deltaNumber?: string): CalendarMonthSync | undefined;
  desiredFor(month: string, deltaNumber?: string): CalendarEventDraft[];
  refresh(): Promise<void>;
  close(): void;
};
let host: ImportFlowHost;
let pending: { file: File; parsed: ParsedSchedule } | null = null;
export function initImportFlow(value: ImportFlowHost) {
  host = value;
}
export const hasPendingImport = () => Boolean(pending);
export function clearPendingImport() {
  pending = null;
}

export async function onFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    open(
      '<div class="busy"><div class="spinner"></div><h2>Анализируем PDF</h2><p>Файл не покидает ваше устройство.</p></div>',
    );
    const parsed = await parsePdf(file);
    pending = { file, parsed };
    await chooseDelta(parsed);
  } catch (error) {
    open(
      "<h2>Не удалось прочитать график</h2><p>" +
        esc(error instanceof Error ? error.message : "Неизвестная ошибка") +
        '</p><button class="primary" autofocus>Закрыть</button>',
    );
    document.querySelector<HTMLButtonElement>("dialog button")!.onclick = host.close;
  } finally {
    (event.target as HTMLInputElement).value = "";
  }
}

export async function chooseDelta(parsed: ParsedSchedule) {
  const preferred =
    host.currentDelta || (await storage.setting<string>("deltaNumber"));
  const automatic =
    preferred &&
    parsed.candidates.find((candidate) => candidate.number === preferred);
  if (automatic && !parsed.warnings.length) {
    await reviewPick(automatic);
    return;
  }
  const choices = parsed.candidates
    .map((candidate) => {
      const workCount = candidate.marks.filter(isWorkMark).length;
      const tentativeCount = candidate.marks.filter(
        (mark) => mark.kind === "tentative",
      ).length;
      return (
        '<button data-delta="' +
        candidate.number +
        '" class="choice ' +
        (candidate.number === preferred ? "recommended" : "") +
        '"><b>' +
        candidate.number +
        "</b><span>" +
        countLabel(workCount, [
          "подтверждённая рабочая отметка",
          "подтверждённые рабочие отметки",
          "подтверждённых рабочих отметок",
        ]) +
        (tentativeCount ? " · возможных " + tentativeCount : "") +
        (candidate.leaveDates.length
          ? " · отпуск " + candidate.leaveDates.length + " дн."
          : "") +
        (candidate.number === preferred ? " · использовали раньше" : "") +
        "</span></button>"
      );
    })
    .join("");
  open(
    "<h2>Чей это график?</h2><p>" +
      humanMonth(parsed.month) +
      " · найдены номера из PDF. " +
      parsed.warnings.join(" ") +
      '</p><div class="choices">' +
      choices +
      '</div><button class="primary" id="cancel">Отмена</button>',
  );
  document
    .querySelectorAll<HTMLButtonElement>("[data-delta]")
    .forEach(
      (button) =>
        (button.onclick = () =>
          run(() =>
            reviewPick(
              parsed.candidates.find(
                (candidate) => candidate.number === button.dataset.delta,
              )!,
            ),
          )),
    );
  document.querySelector("#cancel")!.addEventListener("click", host.close);
}

export function cancellationImportReview(candidate: Candidate) {
  if (!pending) return "";
  const id = pending.parsed.month;
  const projected = [...host.months.filter(m => m.id !== id), {
    ...host.blankMonth(id), marks: candidate.marks, shifts: candidate.shifts,
    candidates: pending.parsed.candidates, rosterComplete: true, deltaNumber: candidate.number,
  }];
  const next = reconcileCancellations(projected, host.personalEvents);
  const rows = next.filter(e => e.kind === "cancel").flatMap(e => {
    const before = host.personalEvents.find(p => p.id === e.id)!;
    const t = e.cancellation!.target;
    const targets = shiftTargets(projected, e.owner, host.personalEvents);
    const relevant = e.start.startsWith(id) || e.cancellation?.state !== before.cancellation?.state;
    if (!relevant) return [];
    return [`<li><b>${esc(e.owner)} · ${esc(e.start)}</b><span>${esc(shiftLabel(t))} — ${esc(cancellationStatus(e, targets, projected))}${e.cancellation!.state === "changed" ? ". Проверьте новую смену после импорта." : ""}</span></li>`];
  });
  return rows.length ? `<aside class="sync-warning"><b>Ваши отмены после импорта</b><ul class="import-diff">${rows.join("")}</ul><span>Изменённая или вновь появившаяся смена действует по новому PDF. При необходимости отмените её отдельно. Google изменится только после синхронизации.</span></aside>` : "";
}
export async function reviewPick(candidate: Candidate) {
  if (!pending) return;
  const old = host.months.find((month) => month.id === pending!.parsed.month);
  const hash = await digest(pending.file);
  if (old?.hash === hash && host.currentDelta === candidate.number) {
    open(
      '<h2>Этот график уже сохранён</h2><p>Файл совпадает с загруженным. Изменений нет.</p><button class="primary" id="close">Готово</button>',
    );
    pending = null;
    document.querySelector("#close")?.addEventListener("click", host.close);
    return;
  }
  open(
    "<h2>" +
      (old ? "Заменить график?" : "Сохранить график?") +
      "</h2><p>" +
      humanMonth(pending.parsed.month) +
      "</p>" +
      importReview(candidate, old, pending.parsed.month) +
      cancellationImportReview(candidate) +
      (host.personalEvents.some((e) => e.start.slice(0, 7) === pending!.parsed.month)
        ? '<aside class="sync-warning"><b>Ваши записи сохранятся</b><span>Если выход появился в PDF, откройте его запись и свяжите совпавшую смену. Пересекающееся время не суммируется.</span></aside>'
        : "") +
      '<button class="primary" id="confirm-import">Сохранить график</button><button id="cancel">Отмена</button>',
  );
  document.querySelector("#cancel")?.addEventListener("click", () => {
    pending = null;
    host.close();
  });
  document
    .querySelector<HTMLButtonElement>("#confirm-import")
    ?.addEventListener("click", (event) => {
      (event.currentTarget as HTMLButtonElement).disabled = true;
      run(() => savePick(candidate));
    });
}

export async function savePick(candidate: Candidate, deltaChangeConfirmed = false) {
  if (!pending) return;
  if (
    !deltaChangeConfirmed &&
    host.currentDelta &&
    candidate.number !== host.currentDelta
  ) {
    const oldSyncs = host.currentAccountSyncs().filter(
      (sync) =>
        sync.deltaNumber === host.currentDelta && Object.keys(sync.events).length,
    );
    if (oldSyncs.length) {
      const oldDelta = host.currentDelta;
      const count = oldSyncs.reduce(
        (sum, sync) => sum + Object.keys(sync.events).length,
        0,
      );
      open(
        "<h2>Импорт меняет D-номер</h2><p>Вы выбрали " +
          esc(candidate.number) +
          ", а для " +
          esc(oldDelta) +
          " в Google отслеживается событий: " +
          count +
          '. Номера не будут смешаны.</p><button class="primary" id="keep-import">Импортировать, события ' +
          esc(oldDelta) +
          ' оставить</button><button class="danger" id="remove-import">Сначала удалить события ' +
          esc(oldDelta) +
          '</button><button id="cancel">Отмена</button>',
      );
      document.querySelector("#cancel")?.addEventListener("click", host.close);
      document
        .querySelector("#keep-import")
        ?.addEventListener("click", () => void savePick(candidate, true));
      document
        .querySelector("#remove-import")
        ?.addEventListener(
          "click",
          () =>
            void removeSyncRecords(oldSyncs, () => savePick(candidate, true)),
        );
      return;
    }
  }
  const old = host.months.find((month) => month.id === pending!.parsed.month);
  const hadSync = Boolean(
    host.syncFor(pending.parsed.month, candidate.number)?.syncedAt,
  );
  const hash = await digest(pending.file);
  const record: MonthRecord = {
    id: pending.parsed.month,
    fileName: pending.file.name,
    importedAt: Date.now(),
    hash,
    marks: candidate.marks,
    candidates: pending.parsed.candidates,
    rosterComplete: true,
    shifts: candidate.shifts,
    leaveDates: candidate.leaveDates,
    leaveCodes: candidate.leaveCodes,
    deltaNumber: candidate.number,
    status: old && old.hash !== hash ? "changed" : "local",
    calendar: { dirty: true },
  };
  await storage.saveImport(record, pending.file);
  void navigator.storage?.persist?.().catch(() => false);
  host.currentDelta = candidate.number;
  host.close();
  pending = null;
  host.selected = record.id;
  host.selectedDate = null;
  if (!old) host.highlightSyncOffer = true;
  await host.refresh();
  if (hadSync) showImportedSyncChanges(record.id);
}

export async function digest(file: File) {
  const value = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(value)]
    .map((item) => item.toString(16).padStart(2, "0"))
    .join("");
}

export function showImportedSyncChanges(month: string) {
  const sync = host.syncFor(month);
  if (!sync) return;
  const plan = planCalendarSync(host.desiredFor(month), sync);
  if (!plan.added.length && !plan.changed.length && !plan.removed.length)
    return;
  open(
    "<h2>График уточнён</h2><p><b>" +
      syncSummary(plan) +
      '</b><br>События Google пока не изменены.</p><button class="primary" id="review-sync">Проверить и синхронизировать</button><button id="cancel">Позже</button>',
  );
  document.querySelector("#cancel")?.addEventListener("click", host.close);
  document
    .querySelector("#review-sync")
    ?.addEventListener("click", () => void beginMonthSync(month));
}

