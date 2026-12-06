import {
  storage,
} from "./db";
import {
  esc,
  openDialog as open,
} from "./ui";
import {
  applyCalendarSync,
  auditCalendarSync,
  calendarSyncId,
  planCalendarSync,
  syncSummary,
  type RemoteAudit,
} from "./calendar-sync";
import {
  calendarRemindersLabel,
  normalizeCalendarReminders,
  reminderOffsetLabel,
  reminderSignature,
} from "./calendar-reminders";
import {
  clearGoogleAccessToken,
  deterministicGoogleEventId,
  discoverDutyAccounts,
  getGoogleAccountEmail,
  GoogleApiError,
  GoogleAuthError,
  googleCalendarGateway,
  hasLiveGoogleToken,
  patchGoogleEventReminders,
  prepareGoogleIdentityServices,
  requestGoogleToken,
  revokeGoogleAccess,
  setGoogleLoginHint,
} from "./google-calendar";
import {
  createGoogleAccountProfileId,
  googleEmailKey,
  resolveGoogleEmailProfile,
} from "./google-account";
import {
  humanMonth,
} from "./schedule";
import type {
  CalendarEventDraft,
  CalendarMonthSync,
  CalendarReminderSettings,
  GoogleIntegrationSettings,
} from "./types";

export type GoogleFlowHost = {
  googleSettings: GoogleIntegrationSettings;
  calendarSyncs: CalendarMonthSync[];
  currentDelta: string;
  selected: string;
  highlightSyncOffer: boolean;
  currentAccountSyncs(): CalendarMonthSync[];
  currentCalendarReminders(): CalendarReminderSettings;
  syncFor(month: string, deltaNumber?: string): CalendarMonthSync | undefined;
  desiredFor(month: string, deltaNumber?: string): CalendarEventDraft[];
  date(value: string): string;
  refresh(): Promise<void>;
  render(): void;
  close(): void;
  showSettings(): void;
};
let host: GoogleFlowHost;
export function initGoogleFlow(value: GoogleFlowHost) {
  host = value;
}

export async function activateGoogleAccount(explicitSwitch: boolean) {
  const accountEmail = await getGoogleAccountEmail();
  const discovery = await discoverDutyAccounts();
  const previous = host.googleSettings.accountProfileId;
  const accountProfileId =
    resolveGoogleEmailProfile(
      accountEmail,
      host.googleSettings,
      explicitSwitch,
      discovery,
      host.calendarSyncs,
    ) || createGoogleAccountProfileId();
  const accountProfiles = {
    ...(host.googleSettings.accountProfiles || {}),
    [googleEmailKey(accountEmail)]: accountProfileId,
  };
  host.googleSettings = {
    ...host.googleSettings,
    enabled: true,
    connectedAt: host.googleSettings.connectedAt || Date.now(),
    accountProfileId,
    accountEmail,
    accountProfiles,
  };
  await storage.set("googleIntegration", host.googleSettings);
  setGoogleLoginHint(accountEmail);
  return previous !== accountProfileId;
}

export async function rememberGoogleSync(timestamp: number) {
  const accountProfileId = host.googleSettings.accountProfileId;
  host.googleSettings = {
    ...host.googleSettings,
    enabled: true,
    lastSyncAt: timestamp,
    lastSyncByAccount: accountProfileId
      ? {
          ...(host.googleSettings.lastSyncByAccount || {}),
          [accountProfileId]: timestamp,
        }
      : host.googleSettings.lastSyncByAccount,
  };
  await storage.set("googleIntegration", host.googleSettings);
}

export function syncErrorKind(error: unknown): "auth" | "offline" | "api" {
  if (error instanceof GoogleAuthError) return "auth";
  if (!navigator.onLine || error instanceof TypeError) return "offline";
  return "api";
}

export async function rememberSyncError(
  month: string,
  error: unknown,
  deltaNumber = host.currentDelta,
) {
  const previous =
    (await storage.sync(
      calendarSyncId(month, deltaNumber, host.googleSettings.accountProfileId),
    )) || host.syncFor(month, deltaNumber);
  const record: CalendarMonthSync = previous
    ? { ...previous, lastError: syncErrorKind(error) }
    : {
        id: calendarSyncId(month, deltaNumber, host.googleSettings.accountProfileId),
        month,
        deltaNumber,
        accountProfileId: host.googleSettings.accountProfileId,
        events: {},
        lastError: syncErrorKind(error),
      };
  await storage.putSync(record);
  host.calendarSyncs = [
    ...host.calendarSyncs.filter((item) => item.id !== record.id),
    record,
  ];
}

export function googleErrorText(error: unknown) {
  if (error instanceof GoogleAuthError) return error.message;
  if (!navigator.onLine || error instanceof TypeError)
    return "Нет подключения к интернету. Локальный календарь продолжает работать.";
  if (error instanceof GoogleApiError && error.status === 412)
    return "Событие изменилось в Google Calendar во время подтверждения. Запустите проверку ещё раз.";
  return error instanceof Error
    ? error.message
    : "Не удалось выполнить операцию Google Calendar.";
}

export async function handleGoogleError(
  month: string,
  error: unknown,
  deltaNumber = host.currentDelta,
) {
  await rememberSyncError(month, error, deltaNumber);
  host.render();
  open(
    "<h2>Google Calendar</h2><p>" +
      esc(googleErrorText(error)) +
      '</p><button class="primary" id="close">Понятно</button>',
  );
  document.querySelector("#close")?.addEventListener("click", host.close);
}

export async function withGoogleAuthorization(
  month: string,
  action: () => Promise<void>,
  errorDelta = host.currentDelta,
) {
  const expectedAccountProfileId = host.googleSettings.accountProfileId;
  if (!navigator.onLine) {
    await handleGoogleError(month, new TypeError("offline"), errorDelta);
    return;
  }
  if (hasLiveGoogleToken()) {
    try {
      await action();
    } catch (error) {
      await handleGoogleError(month, error, errorDelta);
    }
    return;
  }
  try {
    open(
      '<div class="busy"><div class="spinner"></div><h2>Готовим вход через Google</h2><p>PDF и весь график остаются на устройстве.</p></div>',
    );
    await prepareGoogleIdentityServices();
    open(
      '<h2>Google Calendar</h2><p>Google получит только события, которые вы подтвердите для основного календаря. Токен доступа хранится только в памяти до окончания сеанса.</p><button class="primary" id="google-continue">Продолжить с Google</button><button id="cancel">Отмена</button>',
    );
    document.querySelector("#cancel")?.addEventListener("click", host.close);
    document
      .querySelector<HTMLButtonElement>("#google-continue")
      ?.addEventListener("click", async (event) => {
        const button = event.currentTarget as HTMLButtonElement;
        button.disabled = true;
        try {
          await requestGoogleToken("");
          const changedAccount = await activateGoogleAccount(false);
          if (expectedAccountProfileId && changedAccount)
            throw new GoogleAuthError(
              "Google-аккаунт изменился. Повторите операцию для пересчитанного состояния.",
            );
          await action();
        } catch (error) {
          await handleGoogleError(month, error, errorDelta);
        }
      });
  } catch (error) {
    await handleGoogleError(month, error, errorDelta);
  }
}

export async function installationId() {
  const saved = await storage.setting<string>("installationId");
  if (saved) return saved;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const value = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  await storage.set("installationId", value);
  return value;
}

export function previewRows(month: string, plan: ReturnType<typeof planCalendarSync>) {
  const row = (sign: string, title: string, detail: string, tone: string) =>
    '<li class="' +
    tone +
    '"><b>' +
    sign +
    "</b><span>" +
    esc(title) +
    "<small>" +
    esc(detail) +
    "</small></span></li>";
  const eventText = (draft: ReturnType<typeof host.desiredFor>[number]) => {
    const start = draft.start.dateTime.slice(11, 16);
    const end = draft.end.dateTime.slice(11, 16);
    const nextDay =
      draft.start.dateTime.slice(0, 10) !== draft.end.dateTime.slice(0, 10);
    return `${draft.summary} · ${start}–${end}${nextDay ? " следующего дня" : ""}`;
  };
  return [
    ...plan.added.map((draft) =>
      row("+", host.date(draft.date), eventText(draft), "added"),
    ),
    ...plan.changed.map((change) =>
      row(
        "↻",
        host.date(change.after.date),
        eventText(change.before.draft) + " → " + eventText(change.after),
        "changed",
      ),
    ),
    ...plan.removed.map((event) =>
      row("−", host.date(event.draft.date), eventText(event.draft), "removed"),
    ),
  ].join("");
}

export async function beginMonthSync(month: string) {
  host.highlightSyncOffer = false;
  await withGoogleAuthorization(month, () => previewMonthSync(month, false));
}

export async function beginRemoveMonthEvents(
  month: string,
  after?: () => Promise<void>,
) {
  await withGoogleAuthorization(month, () =>
    previewMonthSync(month, true, after),
  );
}

export async function previewMonthSync(
  month: string,
  removeAll: boolean,
  after?: () => Promise<void>,
) {
  const previous = host.syncFor(month);
  const desired = removeAll ? [] : host.desiredFor(month);
  try {
    open(
      '<div class="busy"><div class="spinner"></div><h2>Проверяем Google Calendar</h2><p>Сверяем только события, созданные этой PWA.</p></div>',
    );
    const audits: RemoteAudit[] = previous
      ? await auditCalendarSync(previous, googleCalendarGateway)
      : [];
    const plan = planCalendarSync(desired, previous);
    const remoteChanged = audits.filter(
      (audit) => audit.status === "changed",
    ).length;
    const remoteMissing = audits.filter(
      (audit) => audit.status === "missing",
    ).length;
    const unsafe = audits.filter((audit) => audit.status === "unsafe").length;
    const metadata = audits.filter(
      (audit) => audit.status === "metadata",
    ).length;
    const hasWork =
      plan.added.length +
        plan.changed.length +
        plan.removed.length +
        remoteChanged +
        remoteMissing +
        unsafe +
        metadata >
      0;
    if (!hasWork) {
      if (removeAll) {
        if (previous) await storage.removeSync(previous.id);
        if (after) await after();
        await host.refresh();
        open(
          "<h2>Событий нет</h2><p>Для " +
            humanMonth(month) +
            " и " +
            esc(host.currentDelta) +
            ' в Google Calendar ничего не осталось.</p><button class="primary" id="close">Готово</button>',
        );
        document.querySelector("#close")?.addEventListener("click", host.close);
        return;
      }
      const record: CalendarMonthSync = previous
        ? { ...previous, syncedAt: Date.now(), lastError: undefined }
        : {
            id: calendarSyncId(
              month,
              host.currentDelta,
              host.googleSettings.accountProfileId,
            ),
            month,
            deltaNumber: host.currentDelta,
            accountProfileId: host.googleSettings.accountProfileId,
            syncedAt: Date.now(),
            events: {},
          };
      await storage.putSync(record);
      await rememberGoogleSync(record.syncedAt!);
      await host.refresh();
      open(
        "<h2>Всё актуально</h2><p>Изменений для " +
          humanMonth(month) +
          " и " +
          esc(host.currentDelta) +
          ' нет.</p><button class="primary" id="close">Готово</button>',
      );
      document.querySelector("#close")?.addEventListener("click", host.close);
      return;
    }
    const warning =
      remoteChanged || remoteMissing
        ? '<aside class="sync-warning"><b>Изменения непосредственно в Google</b><span>' +
          (remoteChanged ? `Изменено вручную: ${remoteChanged}. ` : "") +
          (remoteMissing ? `Удалено вручную: ${remoteMissing}. ` : "") +
          "После подтверждения события будут восстановлены по PDF.</span></aside>"
        : "";
    const unsafeWarning = unsafe
      ? '<aside class="sync-warning"><b>Потеряна метка принадлежности: ' +
        unsafe +
        "</b><span>Эти события не будут изменены или удалены. При необходимости PWA создаст безопасную замену.</span></aside>"
      : "";
    const metadataNotice = metadata
      ? '<aside class="sync-warning"><b>Обновление связи Google-аккаунта</b><span>Событий: ' +
        metadata +
        ". Сами смены не изменились; PWA добавит только новую защищённую метку аккаунта.</span></aside>"
      : "";
    const title = removeAll
      ? "Удалить события из Google?"
      : "Подтвердите синхронизацию";
    const rows = previewRows(month, plan);
    const reminderNote = removeAll
      ? ""
      : '<p class="reminder-preview"><b>Уведомления:</b> ' +
        esc(calendarRemindersLabel(host.currentCalendarReminders())) +
        "</p>";
    open(
      "<h2>" +
        title +
        "</h2><p><b>" +
        syncSummary(plan) +
        "</b><br>Основной календарь · " +
        esc(host.currentDelta) +
        "</p>" +
        reminderNote +
        warning +
        unsafeWarning +
        metadataNotice +
        (rows ? '<ul class="sync-preview">' + rows + "</ul>" : "") +
        '<button class="primary" id="apply-sync">' +
        (removeAll ? "Удалить отмеченные события" : "Применить изменения") +
        '</button><button id="cancel">Отмена</button>',
    );
    document.querySelector("#cancel")?.addEventListener("click", host.close);
    document
      .querySelector<HTMLButtonElement>("#apply-sync")
      ?.addEventListener("click", async (event) => {
        const button = event.currentTarget as HTMLButtonElement;
        button.disabled = true;
        try {
          if (!hasLiveGoogleToken()) {
            await requestGoogleToken("");
            if (await activateGoogleAccount(false))
              throw new GoogleAuthError(
                "Google-аккаунт изменился. Откройте синхронизацию ещё раз для пересчитанного состояния.",
              );
          }
          const install = await installationId();
          open(
            '<div class="busy"><div class="spinner"></div><h2>Обновляем Google Calendar</h2><p>Не закрывайте это окно.</p></div>',
          );
          const result = await applyCalendarSync({
            month,
            deltaNumber: host.currentDelta,
            desired,
            previous,
            audits,
            gateway: googleCalendarGateway,
            eventId: (key, recovery) =>
              deterministicGoogleEventId(
                install,
                calendarSyncId(
                  month,
                  host.currentDelta,
                  host.googleSettings.accountProfileId,
                ),
                key,
                recovery,
              ),
            accountProfileId: host.googleSettings.accountProfileId,
            reminders: host.currentCalendarReminders(),
            checkpoint: async (sync) => {
              await storage.putSync(sync);
            },
          });
          if (removeAll) await storage.removeSync(result.id);
          else await storage.putSync(result);
          await rememberGoogleSync(result.syncedAt!);
          if (after) await after();
          await host.refresh();
          open(
            "<h2>" +
              (removeAll ? "События удалены" : "Синхронизация завершена") +
              "</h2><p>Изменения применены только к событиям PWA для " +
              humanMonth(month) +
              " и " +
              esc(host.currentDelta) +
              '.</p><button class="primary" id="close">Готово</button>',
          );
          document.querySelector("#close")?.addEventListener("click", host.close);
        } catch (error) {
          await handleGoogleError(month, error);
        }
      });
  } catch (error) {
    await handleGoogleError(month, error);
  }
}

export function showGoogleSettings() {
  const records = host.currentAccountSyncs().filter(
    (sync) => Object.keys(sync.events).length,
  );
  const eventCount = records.reduce(
    (sum, sync) => sum + Object.keys(sync.events).length,
    0,
  );
  const currentRecord = host.selected ? host.syncFor(host.selected) : undefined;
  const currentEventCount = currentRecord
    ? Object.keys(currentRecord.events).length
    : 0;
  const status = host.googleSettings.enabled
    ? "<b>" +
      esc(
        host.googleSettings.accountEmail ||
          "Аккаунт будет определён при следующей проверке",
      ) +
      "</b> · Подключено"
    : "Интеграция выключена. Локальные функции работают без Google.";
  const syncAction =
    host.googleSettings.enabled && host.selected
      ? '<button class="primary" id="google-sync-current">Проверить / синхронизировать ' +
        esc(humanMonth(host.selected)) +
        "</button>"
      : "";
  const removeMonthAction = currentEventCount
    ? '<button class="calendar-button google-remove-month" id="remove-google-current">Удалить события ' +
      esc(humanMonth(host.selected)) +
      " из Google <span>локальный график оставить</span></button>"
    : "";
  const remindersAction = host.googleSettings.enabled
    ? '<button class="calendar-button reminder-settings-button" id="calendar-reminders"><b>Уведомления о сменах</b><span>' +
      esc(calendarRemindersLabel(host.currentCalendarReminders())) +
      "</span><small>" +
      (eventCount
        ? "Можно применить сразу ко всем синхронизированным сменам"
        : "Будет применяться к новым сменам") +
      "</small></button>"
    : "";
  open(
    "<h2>Google Calendar</h2><p>" +
      status +
      "</p><p>Смены добавляются в ваш основной календарь. Приложение изменяет только созданные им события.</p>" +
      syncAction +
      remindersAction +
      (host.googleSettings.enabled
        ? '<button class="calendar-button" id="switch-google">Сменить Google-аккаунт <span>выбрать явно</span></button><button class="calendar-button" id="disconnect-google">Отключить интеграцию <span>события оставить</span></button>'
        : '<button class="primary" id="connect-google">Подключить Google Calendar</button>') +
      removeMonthAction +
      (eventCount
        ? '<button class="danger" id="remove-all-google">Удалить все события PWA из Google (' +
          eventCount +
          ")</button>"
        : "") +
      '<button id="back">Назад</button>',
  );
  document.querySelector("#back")?.addEventListener("click", host.showSettings);
  document
    .querySelector("#connect-google")
    ?.addEventListener("click", () => void connectGoogleFromSettings());
  document
    .querySelector("#switch-google")
    ?.addEventListener("click", () => void switchGoogleAccount());
  document
    .querySelector("#google-sync-current")
    ?.addEventListener("click", () => {
      host.close();
      void beginMonthSync(host.selected);
    });
  document
    .querySelector("#calendar-reminders")
    ?.addEventListener("click", showCalendarReminderSettings);
  document
    .querySelector("#remove-google-current")
    ?.addEventListener("click", () => void beginRemoveMonthEvents(host.selected));
  document
    .querySelector("#disconnect-google")
    ?.addEventListener("click", async () => {
      await revokeGoogleAccess();
      host.googleSettings = {
        ...host.googleSettings,
        enabled: false,
        accountEmail: undefined,
      };
      await storage.set("googleIntegration", host.googleSettings);
      setGoogleLoginHint(undefined);
      showGoogleSettings();
    });
  document
    .querySelector("#remove-all-google")
    ?.addEventListener(
      "click",
      () => void removeSyncRecords(records, async () => {}),
    );
}

export function showCalendarReminderSettings() {
  const current = host.currentCalendarReminders();
  const option = (
    mode: CalendarReminderSettings["mode"],
    title: string,
    text: string,
  ) =>
    '<button class="choice ' +
    (current.mode === mode ? "recommended" : "") +
    '" data-reminder-mode="' +
    mode +
    '"><b>' +
    title +
    "</b><span>" +
    text +
    "</span></button>";
  open(
    '<h2>Уведомления о сменах</h2><p>Напоминания отсчитываются от начала смены. Настройка относится только к событиям этой PWA.</p><div class="choices">' +
      option(
        "default",
        "Как в Google Calendar",
        "Использовать стандартные уведомления основного календаря",
      ) +
      option("none", "Без уведомлений", "Создавать смены без напоминаний") +
      option(
        "custom",
        "Настроить",
        current.mode === "custom"
          ? calendarRemindersLabel(current)
          : "Одно или несколько напоминаний до начала смены",
      ) +
      '</div><button id="back">Назад</button>',
  );
  document
    .querySelector("#back")
    ?.addEventListener("click", showGoogleSettings);
  document
    .querySelector('[data-reminder-mode="default"]')
    ?.addEventListener("click", () =>
      confirmCalendarReminderSettings({ mode: "default" }),
    );
  document
    .querySelector('[data-reminder-mode="none"]')
    ?.addEventListener("click", () =>
      confirmCalendarReminderSettings({ mode: "none" }),
    );
  document
    .querySelector('[data-reminder-mode="custom"]')
    ?.addEventListener("click", () =>
      showCustomCalendarReminders(
        current.mode === "custom" ? current.minutes : [60],
      ),
    );
}

export function showCustomCalendarReminders(initial: number[]) {
  let selectedMinutes = [...new Set(initial)].sort((a, b) => a - b).slice(0, 5);
  const renderEditor = () => {
    const presets = [15, 60, 120, 720, 1_440]
      .map(
        (minutes) =>
          '<button data-reminder-preset="' +
          minutes +
          '"' +
          (selectedMinutes.includes(minutes)
            ? ' class="active" aria-pressed="true"'
            : ' aria-pressed="false"') +
          ">" +
          reminderOffsetLabel(minutes) +
          "</button>",
      )
      .join("");
    const chips = selectedMinutes.length
      ? selectedMinutes
          .map(
            (minutes) =>
              '<button class="reminder-chip" data-remove-reminder="' +
              minutes +
              '" aria-label="Убрать ' +
              esc(reminderOffsetLabel(minutes)) +
              '">' +
              esc(reminderOffsetLabel(minutes)) +
              " ×</button>",
          )
          .join("")
      : '<span class="reminder-empty">Выберите хотя бы одно напоминание</span>';
    open(
      '<h2>Свои уведомления</h2><p>Можно установить до пяти напоминаний.</p><div class="reminder-presets">' +
        presets +
        '</div><div class="reminder-chips">' +
        chips +
        '</div><div class="reminder-add"><input id="reminder-value" type="number" inputmode="numeric" min="1" value="30" aria-label="Интервал"><select id="reminder-unit" aria-label="Единица времени"><option value="1">минут</option><option value="60">часов</option><option value="1440">дней</option></select><button id="add-reminder">Добавить</button></div><button class="primary" id="save-reminders"' +
        (selectedMinutes.length ? "" : " disabled") +
        '>Продолжить</button><button id="back">Назад</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showCalendarReminderSettings);
    document
      .querySelectorAll<HTMLButtonElement>("[data-reminder-preset]")
      .forEach((button) =>
        button.addEventListener("click", () => {
          const minutes = Number(button.dataset.reminderPreset);
          selectedMinutes = selectedMinutes.includes(minutes)
            ? selectedMinutes.filter((item) => item !== minutes)
            : [...selectedMinutes, minutes].sort((a, b) => a - b).slice(0, 5);
          renderEditor();
        }),
      );
    document
      .querySelectorAll<HTMLButtonElement>("[data-remove-reminder]")
      .forEach((button) =>
        button.addEventListener("click", () => {
          selectedMinutes = selectedMinutes.filter(
            (item) => item !== Number(button.dataset.removeReminder),
          );
          renderEditor();
        }),
      );
    document.querySelector("#add-reminder")?.addEventListener("click", () => {
      const value = Number(
        document.querySelector<HTMLInputElement>("#reminder-value")?.value,
      );
      const unit = Number(
        document.querySelector<HTMLSelectElement>("#reminder-unit")?.value,
      );
      const minutes = value * unit;
      if (
        !Number.isInteger(minutes) ||
        minutes < 0 ||
        minutes > 40_320 ||
        selectedMinutes.length >= 5
      )
        return;
      selectedMinutes = [...new Set([...selectedMinutes, minutes])].sort(
        (a, b) => a - b,
      );
      renderEditor();
    });
    document.querySelector("#save-reminders")?.addEventListener("click", () =>
      confirmCalendarReminderSettings({
        mode: "custom",
        minutes: selectedMinutes,
      }),
    );
  };
  renderEditor();
}

export function confirmCalendarReminderSettings(value: CalendarReminderSettings) {
  const next = normalizeCalendarReminders(value);
  const records = host.currentAccountSyncs().filter(
    (sync) => Object.keys(sync.events).length,
  );
  const eventCount = records.reduce(
    (sum, sync) => sum + Object.keys(sync.events).length,
    0,
  );
  if (!eventCount) {
    void saveCalendarReminderSettings(next).then(showGoogleSettings);
    return;
  }
  open(
    "<h2>Применить уведомления?</h2><p><b>" +
      esc(calendarRemindersLabel(next)) +
      '</b><br>Новая настройка всегда будет использоваться для следующих смен.</p><button class="primary" id="reminders-all">Применить ко всем сменам (' +
      eventCount +
      ')</button><button id="reminders-new">Только для новых</button><button id="back">Отмена</button>',
  );
  document
    .querySelector("#back")
    ?.addEventListener("click", showCalendarReminderSettings);
  document
    .querySelector("#reminders-new")
    ?.addEventListener("click", async () => {
      await saveCalendarReminderSettings(next);
      showGoogleSettings();
    });
  document
    .querySelector("#reminders-all")
    ?.addEventListener("click", async () => {
      await saveCalendarReminderSettings(next);
      await updateAllCalendarReminders(records, next);
    });
}

export async function saveCalendarReminderSettings(value: CalendarReminderSettings) {
  host.googleSettings = {
    ...host.googleSettings,
    calendarReminders: normalizeCalendarReminders(value),
  };
  await storage.set("googleIntegration", host.googleSettings);
}

export async function updateAllCalendarReminders(
  records: CalendarMonthSync[],
  settings: CalendarReminderSettings,
) {
  const contextMonth = records[0]?.month || host.selected;
  await withGoogleAuthorization(contextMonth, async () => {
    open(
      '<div class="busy"><div class="spinner"></div><h2>Проверяем события Google</h2><p>Проверяем защищённые метки PWA перед обновлением.</p></div>',
    );
    const audited: Array<{ sync: CalendarMonthSync; audits: RemoteAudit[] }> =
      [];
    for (const sync of records)
      audited.push({
        sync,
        audits: await auditCalendarSync(sync, googleCalendarGateway),
      });
    const allAudits = audited.flatMap((item) => item.audits);
    const updateCount = allAudits.filter(
      (audit) =>
        audit.status === "ok" ||
        audit.status === "changed" ||
        audit.status === "metadata",
    ).length;
    const missing = allAudits.filter(
      (audit) => audit.status === "missing",
    ).length;
    const unsafe = allAudits.filter(
      (audit) => audit.status === "unsafe",
    ).length;
    const skipped = missing + unsafe;
    if (!updateCount) {
      open(
        "<h2>Нет доступных событий</h2><p>Не найдено событий PWA, которым можно безопасно изменить уведомления." +
          (skipped ? " Пропущено: " + skipped + "." : "") +
          '</p><button class="primary" id="back">Понятно</button>',
      );
      document
        .querySelector("#back")
        ?.addEventListener("click", showGoogleSettings);
      return;
    }
    open(
      "<h2>Обновить уведомления?</h2><p><b>" +
        esc(calendarRemindersLabel(settings)) +
        "</b><br>Будет обновлено событий: " +
        updateCount +
        ". Время, название и содержание событий не изменятся." +
        (skipped
          ? " Пропущено удалённых или небезопасных событий: " + skipped + "."
          : "") +
        '</p><button class="primary" id="confirm-reminder-update">Обновить уведомления</button><button id="back">Отмена</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showGoogleSettings);
    document
      .querySelector<HTMLButtonElement>("#confirm-reminder-update")
      ?.addEventListener("click", async (event) => {
        (event.currentTarget as HTMLButtonElement).disabled = true;
        try {
          if (!hasLiveGoogleToken()) {
            await requestGoogleToken("");
            if (await activateGoogleAccount(false))
              throw new GoogleAuthError(
                "Google-аккаунт изменился. Повторите операцию для выбранного аккаунта.",
              );
          }
          open(
            '<div class="busy"><div class="spinner"></div><h2>Обновляем уведомления</h2><p>Не закрывайте это окно.</p></div>',
          );
          const signature = reminderSignature(settings);
          const timestamp = Date.now();
          for (const item of audited) {
            const events = { ...item.sync.events };
            for (const audit of item.audits) {
              if (
                audit.status !== "ok" &&
                audit.status !== "changed" &&
                audit.status !== "metadata"
              )
                continue;
              const tracked = events[audit.key];
              if (!tracked || !audit.remote) continue;
              const remote = await patchGoogleEventReminders(
                tracked.eventId,
                settings,
                audit.remote.etag,
              );
              events[audit.key] = {
                ...tracked,
                reminderSignature: signature,
                etag:
                  audit.status === "changed"
                    ? tracked.etag
                    : remote.etag || tracked.etag,
                updated: remote.updated || tracked.updated,
              };
            }
            await storage.putSync({
              ...item.sync,
              events,
              syncedAt: timestamp,
              lastError: undefined,
            });
          }
          await rememberGoogleSync(timestamp);
          await host.refresh();
          open(
            "<h2>Уведомления обновлены</h2><p>Настройка применена к " +
              updateCount +
              " событиям этой PWA." +
              (skipped ? " Пропущено: " + skipped + "." : "") +
              '</p><button class="primary" id="back">Готово</button>',
          );
          document
            .querySelector("#back")
            ?.addEventListener("click", showGoogleSettings);
        } catch (error) {
          await handleGoogleError(contextMonth, error);
        }
      });
  });
}

export async function switchGoogleAccount() {
  if (!navigator.onLine) {
    open(
      '<h2>Нет сети</h2><p>Смена Google-аккаунта требует интернет.</p><button class="primary" id="back">Понятно</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showGoogleSettings);
    return;
  }
  try {
    open(
      '<div class="busy"><div class="spinner"></div><h2>Готовим выбор аккаунта</h2></div>',
    );
    await prepareGoogleIdentityServices();
    open(
      '<h2>Сменить Google-аккаунт?</h2><p>События и история синхронизации прежнего аккаунта сохранятся отдельно и не будут смешаны с выбранным аккаунтом.</p><button class="primary" id="select-google-account">Выбрать Google-аккаунт</button><button id="back">Отмена</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showGoogleSettings);
    document
      .querySelector<HTMLButtonElement>("#select-google-account")
      ?.addEventListener("click", async (event) => {
        const button = event.currentTarget as HTMLButtonElement;
        button.disabled = true;
        try {
          clearGoogleAccessToken();
          await requestGoogleToken("select_account");
          await activateGoogleAccount(true);
          await host.refresh();
          open(
            "<h2>Google-аккаунт выбран</h2><p><b>" +
              esc(host.googleSettings.accountEmail || "") +
              '</b><br>Состояние синхронизации пересчитано для выбранного основного календаря. Данные других аккаунтов остались изолированы.</p><button class="primary" id="back">Готово</button>',
          );
          document
            .querySelector("#back")
            ?.addEventListener("click", showGoogleSettings);
        } catch (error) {
          open(
            "<h2>Не удалось сменить аккаунт</h2><p>" +
              esc(googleErrorText(error)) +
              '</p><button class="primary" id="back">Понятно</button>',
          );
          document
            .querySelector("#back")
            ?.addEventListener("click", showGoogleSettings);
        }
      });
  } catch (error) {
    open(
      "<h2>Не удалось сменить аккаунт</h2><p>" +
        esc(googleErrorText(error)) +
        '</p><button class="primary" id="back">Понятно</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showGoogleSettings);
  }
}

export async function connectGoogleFromSettings() {
  if (!navigator.onLine) {
    open(
      '<h2>Нет сети</h2><p>Подключение Google требует интернет. Все локальные функции доступны офлайн.</p><button class="primary" id="back">Понятно</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showGoogleSettings);
    return;
  }
  try {
    open(
      '<div class="busy"><div class="spinner"></div><h2>Готовим вход через Google</h2></div>',
    );
    await prepareGoogleIdentityServices();
    open(
      '<h2>Подключить Google Calendar?</h2><p>Токен не сохраняется долговременно. Никакие события не будут созданы до отдельного подтверждения синхронизации месяца.</p><button class="primary" id="authorize-google">Продолжить с Google</button><button id="back">Отмена</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showGoogleSettings);
    document
      .querySelector("#authorize-google")
      ?.addEventListener("click", async () => {
        try {
          await requestGoogleToken("");
          await activateGoogleAccount(false);
          showGoogleSettings();
        } catch (error) {
          open(
            "<h2>Не удалось подключить</h2><p>" +
              esc(googleErrorText(error)) +
              '</p><button class="primary" id="back">Понятно</button>',
          );
          document
            .querySelector("#back")
            ?.addEventListener("click", showGoogleSettings);
        }
      });
  } catch (error) {
    open(
      "<h2>Не удалось подключить</h2><p>" +
        esc(googleErrorText(error)) +
        '</p><button class="primary" id="back">Понятно</button>',
    );
    document
      .querySelector("#back")
      ?.addEventListener("click", showGoogleSettings);
  }
}

export async function removeSyncRecords(
  records: CalendarMonthSync[],
  after: () => Promise<void>,
) {
  if (!records.length) {
    await after();
    await host.refresh();
    return;
  }
  const contextMonth = records[0].month;
  await withGoogleAuthorization(
    contextMonth,
    async () => {
      open(
        '<div class="busy"><div class="spinner"></div><h2>Проверяем события Google</h2></div>',
      );
      const audited: Array<{ sync: CalendarMonthSync; audits: RemoteAudit[] }> =
        [];
      for (const sync of records)
        audited.push({
          sync,
          audits: await auditCalendarSync(sync, googleCalendarGateway),
        });
      const total = records.reduce(
        (sum, sync) => sum + Object.keys(sync.events).length,
        0,
      );
      const changed = audited
        .flatMap((item) => item.audits)
        .filter((audit) => audit.status === "changed").length;
      const missing = audited
        .flatMap((item) => item.audits)
        .filter((audit) => audit.status === "missing").length;
      const unsafe = audited
        .flatMap((item) => item.audits)
        .filter((audit) => audit.status === "unsafe").length;
      open(
        "<h2>Удалить события PWA из Google?</h2><p>Отслеживаемых событий: " +
          total +
          "." +
          (changed ? " Изменено вручную: " + changed + "." : "") +
          (missing ? " Уже удалено: " + missing + "." : "") +
          "</p>" +
          (unsafe
            ? '<aside class="sync-warning"><b>Без метки PWA: ' +
              unsafe +
              "</b><span>Они не будут затронуты.</span></aside>"
            : "") +
          '<button class="danger" id="confirm-remove-google">Удалить подтверждённые события</button><button id="cancel">Отмена</button>',
      );
      document.querySelector("#cancel")?.addEventListener("click", host.close);
      document
        .querySelector("#confirm-remove-google")
        ?.addEventListener("click", async () => {
          try {
            if (!hasLiveGoogleToken()) {
              await requestGoogleToken("");
              if (await activateGoogleAccount(false))
                throw new GoogleAuthError(
                  "Google-аккаунт изменился. Повторите операцию для выбранного аккаунта.",
                );
            }
            open(
              '<div class="busy"><div class="spinner"></div><h2>Удаляем события PWA</h2></div>',
            );
            const install = await installationId();
            for (const item of audited) {
              await applyCalendarSync({
                month: item.sync.month,
                deltaNumber: item.sync.deltaNumber,
                desired: [],
                previous: item.sync,
                audits: item.audits,
                gateway: googleCalendarGateway,
                eventId: (key, recovery) =>
                  deterministicGoogleEventId(
                    install,
                    item.sync.id,
                    key,
                    recovery,
                  ),
                accountProfileId: item.sync.accountProfileId,
                checkpoint: async (sync) => {
                  await storage.putSync(sync);
                },
              });
              await storage.removeSync(item.sync.id);
            }
            await after();
            await rememberGoogleSync(Date.now());
            await host.refresh();
            open(
              '<h2>Готово</h2><p>Удалены только события, однозначно отмеченные как созданные этой PWA.</p><button class="primary" id="close">Закрыть</button>',
            );
            document.querySelector("#close")?.addEventListener("click", host.close);
          } catch (error) {
            await handleGoogleError(
              contextMonth,
              error,
              records[0].deltaNumber,
            );
          }
        });
    },
    records[0].deltaNumber,
  );
}

