// Control panel client. Plain modules on purpose: no build step, no bundler,
// and the whole thing is served from the local orchestrator.

const els = {
  accounts: document.getElementById("accounts"),
  accountsEmpty: document.getElementById("accounts-empty"),
  gameId: document.getElementById("game-id"),
  browserMode: document.getElementById("browser-mode"),
  onlineCount: document.getElementById("online-count"),
  connection: document.getElementById("connection"),
  log: document.getElementById("log"),
  autoscroll: document.getElementById("autoscroll"),
  clearLog: document.getElementById("clear-log"),
  addAccount: document.getElementById("add-account"),
  addDialog: document.getElementById("add-dialog"),
  addForm: document.getElementById("add-form"),
  addCancel: document.getElementById("add-cancel"),
  addSubmit: document.getElementById("add-submit"),
  addError: document.getElementById("add-error"),
};

const accountTemplate = document.getElementById("account-template");
const taskTemplate = document.getElementById("task-template");

/** Cards are reused across renders so focus and scroll position survive. */
const cards = new Map();
/** Actions in flight, so a double click cannot fire two logins. */
const pending = new Set();

const STATUS_LABEL = {
  offline: "chưa kết nối",
  connecting: "đang đăng nhập",
  online: "đang chạy",
  error: "lỗi",
};

const OUTCOME_LABEL = {
  performed: "đã chạy",
  skipped: "bỏ qua",
  blocked: "bị chặn",
  failed: "thất bại",
};

const request = async (method, path, body) => {
  const response = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Yêu cầu thất bại (${response.status})`);
  return data;
};

const post = (path, body) => request("POST", path, body ?? {});

const withPending = async (key, button, label, run) => {
  if (pending.has(key)) return;
  pending.add(key);
  const original = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    await run();
  } catch (error) {
    appendLog({
      at: new Date().toISOString(),
      level: "error",
      accountId: null,
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    pending.delete(key);
    button.disabled = false;
    button.textContent = original;
  }
};

const formatRelative = (iso) => {
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return null;
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
};

const formatTime = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "--:--:--"
    : date.toLocaleTimeString("vi-VN", { hour12: false });
};

let canReveal = true;
let registryWritable = false;

function renderState(state) {
  canReveal = state.canReveal;
  registryWritable = state.registryWritable;
  els.addAccount.hidden = !state.registryWritable;
  els.gameId.textContent = state.gameId;

  const online = state.accounts.filter((account) => account.status === "online").length;
  const shown = state.accounts.filter((account) => account.visible).length;
  els.browserMode.textContent = state.canReveal
    ? `${shown} cửa sổ đang mở`
    : "không có màn hình";
  els.onlineCount.textContent = `${online} đang chạy`;

  els.accountsEmpty.hidden = state.accounts.length > 0;

  const seen = new Set();
  for (const account of state.accounts) {
    seen.add(account.accountId);
    let card = cards.get(account.accountId);
    if (!card) {
      card = accountTemplate.content.firstElementChild.cloneNode(true);
      cards.set(account.accountId, card);
      els.accounts.append(card);
      wireCard(card, account.accountId);
    }
    renderCard(card, account);
  }
  for (const [id, card] of cards) {
    if (!seen.has(id)) {
      card.remove();
      cards.delete(id);
    }
  }
}

function wireCard(card, accountId) {
  card.querySelector('[data-action="login"]').addEventListener("click", (event) =>
    withPending(`${accountId}:login`, event.currentTarget, "Đang mở…", () =>
      post(`/api/accounts/${accountId}/login`),
    ),
  );
  card.querySelector('[data-action="logout"]').addEventListener("click", (event) =>
    withPending(`${accountId}:logout`, event.currentTarget, "Đang đóng…", () =>
      post(`/api/accounts/${accountId}/logout`),
    ),
  );
  card.querySelector('[data-action="refresh"]').addEventListener("click", (event) =>
    withPending(`${accountId}:refresh`, event.currentTarget, "…", () =>
      post(`/api/accounts/${accountId}/refresh`),
    ),
  );
  card.querySelector('[data-action="reveal"]').addEventListener("click", (event) =>
    withPending(`${accountId}:reveal`, event.currentTarget, "Đang mở…", () =>
      post(`/api/accounts/${accountId}/reveal`),
    ),
  );
  card.querySelector('[data-action="hide"]').addEventListener("click", (event) =>
    withPending(`${accountId}:hide`, event.currentTarget, "Đang ẩn…", () =>
      post(`/api/accounts/${accountId}/hide`),
    ),
  );
  card.querySelector('[data-action="remove"]').addEventListener("click", (event) => {
    const label = cards.get(accountId)?.querySelector("[data-label]")?.textContent ?? accountId;
    if (!confirm(`Xoá "${label}" khỏi registry?\n\nTài khoản trong game không bị ảnh hưởng, chỉ xoá khỏi accounts.json.`)) {
      return;
    }
    return withPending(`${accountId}:remove`, event.currentTarget, "…", () =>
      request("DELETE", `/api/accounts/${accountId}`),
    );
  });
}

function renderCard(card, account) {
  const online = account.status === "online";
  const busy = account.status === "connecting";

  // Not `dataset.status`: that would also match the `[data-status]` selector
  // used for the text tag, and the dot comes first in the DOM.
  card.querySelector("[data-dot]").dataset.state = account.status;
  card.querySelector("[data-status]").textContent = STATUS_LABEL[account.status] ?? account.status;

  const name = account.game?.characterName;
  const level = account.game?.level;
  card.querySelector("[data-label]").textContent = name
    ? `${name}${level ? ` · LV${level}` : ""}`
    : account.label;

  const subtitleParts = [account.accountId];
  if (account.server) subtitleParts.push(account.server);
  if (name && account.label !== name) subtitleParts.push(account.label);
  card.querySelector("[data-subtitle]").textContent = subtitleParts.join(" · ");

  const error = card.querySelector("[data-error]");
  error.textContent = account.error ?? "";
  error.hidden = !account.error;

  renderFacts(card.querySelector("[data-facts]"), account);
  renderTasks(card.querySelector("[data-tasks]"), account);

  const loginBtn = card.querySelector('[data-action="login"]');
  const logoutBtn = card.querySelector('[data-action="logout"]');
  const refreshBtn = card.querySelector('[data-action="refresh"]');
  const revealBtn = card.querySelector('[data-action="reveal"]');
  const hideBtn = card.querySelector('[data-action="hide"]');
  const removeBtn = card.querySelector('[data-action="remove"]');

  loginBtn.hidden = online;
  loginBtn.disabled = busy || !account.enabled;
  loginBtn.textContent = account.status === "error" ? "Thử lại" : "Đăng nhập";
  logoutBtn.hidden = !online;
  logoutBtn.disabled = account.moving;
  refreshBtn.hidden = !online;
  refreshBtn.disabled = account.moving;

  // One button, two jobs: open a window for a background session, or raise
  // the window it already has.
  revealBtn.hidden = !online || !canReveal;
  revealBtn.disabled = account.moving;
  // One name for one button: it opens a window or raises the existing one,
  // and the operator does not need to care which.
  revealBtn.textContent = account.moving ? "Đang mở…" : "Hiện phiên";
  revealBtn.title = account.visible
    ? "Đưa cửa sổ của phiên này lên trước"
    : "Mở cửa sổ game cho phiên đang chạy ngầm";
  hideBtn.hidden = !online || !account.visible || !canReveal;
  hideBtn.disabled = account.moving;
  // Hidden rather than disabled while a session is open: a greyed-out button
  // would just take a row to itself in the action bar.
  removeBtn.hidden = !registryWritable || online || busy;

  if (!account.enabled) {
    card.querySelector("[data-status]").textContent = "đã tắt";
  }
}

function renderFacts(list, account) {
  const game = account.game;
  if (!online(account) || !game) {
    list.hidden = true;
    list.replaceChildren();
    return;
  }

  const rows = [];
  rows.push(["Phiên", account.visible ? "đang mở cửa sổ" : "chạy ngầm"]);
  if (!game.inWorld) rows.push(["Trạng thái", "chưa vào thế giới — bấm Hiện phiên để thao tác"]);
  if (game.location) rows.push(["Bản đồ", game.location]);
  for (const [key, value] of Object.entries(game.extra ?? {})) rows.push([key, value]);
  if (game.openWindows?.length) rows.push(["Cửa sổ đang mở", game.openWindows.join(", ")]);

  list.hidden = rows.length === 0;
  list.replaceChildren(
    ...rows.flatMap(([key, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = key;
      const dd = document.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
}

const online = (account) => account.status === "online";

function renderTasks(container, account) {
  const existing = new Map(
    [...container.children].map((node) => [node.dataset.taskId, node]),
  );

  for (const task of account.tasks) {
    let row = existing.get(task.taskId);
    if (!row) {
      row = taskTemplate.content.firstElementChild.cloneNode(true);
      row.dataset.taskId = task.taskId;
      container.append(row);
      row.querySelector('[data-action="toggle-task"]').addEventListener("click", (event) => {
        const action = row.dataset.running === "true" ? "stop" : "start";
        withPending(`${account.accountId}:${task.taskId}`, event.currentTarget, "…", () =>
          post(`/api/accounts/${account.accountId}/tasks/${task.taskId}/${action}`),
        );
      });
      wireChoices(row, account.accountId, task.taskId);
    }
    existing.delete(task.taskId);
    renderTask(row, task, account);
  }
  for (const orphan of existing.values()) orphan.remove();
}

function renderTask(row, task, account) {
  row.dataset.running = String(task.running);
  row.querySelector("[data-name]").textContent = task.displayName;
  row.querySelector("[data-quota]").textContent = `${task.runsToday}/${task.dailyLimit}`;

  // The countdown already says why a running task is idle, so only surface a
  // detail line when it carries something the countdown does not.
  const meta = [];
  if (task.stopping) {
    meta.push("đang dừng…");
  } else if (task.running) {
    const wait = formatRelative(task.nextEligibleAt);
    meta.push(wait ? `đang chạy · lượt sau sau ${wait}` : "đang chạy · sẵn sàng");
  } else if (task.runsToday >= task.dailyLimit) {
    meta.push("hết lượt hôm nay");
  } else if (task.lastOutcome) {
    meta.push(`lần cuối: ${OUTCOME_LABEL[task.lastOutcome] ?? task.lastOutcome}`);
  } else {
    meta.push("chưa chạy hôm nay");
  }
  if (task.configurable) {
    meta.push(task.selectedCount === 0 ? "chưa chọn mục nào" : `${task.selectedCount} mục đã chọn`);
  }
  if (task.lastDetail && task.lastOutcome !== "skipped") meta.push(task.lastDetail);
  row.querySelector("[data-meta]").textContent = meta.join(" — ");

  // The gear only makes sense for a task that has choices, and only while the
  // account is online - the list is read from its live session.
  const gear = row.querySelector('[data-action="toggle-choices"]');
  gear.hidden = !task.configurable || !online(account);

  const button = row.querySelector('[data-action="toggle-task"]');
  button.textContent = task.stopping ? "Đang dừng…" : task.running ? "Dừng" : "Chạy";
  button.classList.toggle("btn-danger", task.running && !task.stopping);
  button.disabled =
    task.stopping ||
    !online(account) ||
    (!task.running && task.runsToday >= task.dailyLimit);
}

// --- per-task choices -------------------------------------------------------
// Choices are read from the live game on demand rather than kept in state:
// the list depends on the character, and it only matters while the panel is
// open. `pendingSelection` holds unsaved ticks so a state refresh cannot wipe
// what the operator is in the middle of choosing.
const pendingSelection = new Map();

function wireChoices(row, accountId, taskId) {
  const key = `${accountId}:${taskId}`;
  const panel = row.querySelector("[data-choices]");
  const list = row.querySelector("[data-choice-list]");
  const hint = row.querySelector("[data-choices-hint]");

  row.querySelector('[data-action="toggle-choices"]').addEventListener("click", async (event) => {
    if (!panel.hidden) {
      panel.hidden = true;
      pendingSelection.delete(key);
      return;
    }
    panel.hidden = false;
    list.replaceChildren();
    hint.hidden = false;
    hint.textContent = "Đang đọc từ game…";

    await withPending(`${key}:choices`, event.currentTarget, "…", async () => {
      const data = await post(`/api/accounts/${accountId}/tasks/${taskId}/choices`);
      const selected = new Set(Array.isArray(data.selected?.dungeons) ? data.selected.dungeons : []);
      pendingSelection.set(key, selected);

      if (data.choices.length === 0) {
        hint.textContent = "Game không trả về mục nào.";
        return;
      }
      hint.hidden = true;
      list.replaceChildren(...data.choices.map((choice) => renderChoice(choice, selected, key)));
    });
  });

  row.querySelector('[data-action="choices-all"]').addEventListener("click", () => {
    for (const input of list.querySelectorAll("input:not(:disabled)")) {
      input.checked = true;
      input.dispatchEvent(new Event("change"));
    }
  });
  row.querySelector('[data-action="choices-none"]').addEventListener("click", () => {
    for (const input of list.querySelectorAll("input")) {
      input.checked = false;
      input.dispatchEvent(new Event("change"));
    }
  });
  row.querySelector('[data-action="choices-save"]').addEventListener("click", (event) =>
    withPending(`${key}:save`, event.currentTarget, "Đang lưu…", async () => {
      await post(`/api/accounts/${accountId}/tasks/${taskId}/options`, {
        dungeons: [...(pendingSelection.get(key) ?? [])],
      });
      panel.hidden = true;
      pendingSelection.delete(key);
    }),
  );
}

function renderChoice(choice, selected, key) {
  const label = document.createElement("label");
  label.className = "choice";
  label.dataset.available = String(choice.available);

  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = selected.has(choice.value);
  input.disabled = !choice.available;
  input.addEventListener("change", () => {
    const set = pendingSelection.get(key) ?? new Set();
    if (input.checked) set.add(choice.value);
    else set.delete(choice.value);
    pendingSelection.set(key, set);
  });

  const name = document.createElement("span");
  name.textContent = choice.label;

  label.append(input, name);
  if (choice.detail) {
    const detail = document.createElement("span");
    detail.className = "choice-detail";
    detail.textContent = choice.detail;
    label.append(detail);
  }
  if (!choice.available) label.title = "Nhân vật chưa đủ điều kiện";
  return label;
}

function appendLog(entry) {
  const item = document.createElement("li");
  item.dataset.level = entry.level;

  const time = document.createElement("time");
  time.dateTime = entry.at;
  time.textContent = formatTime(entry.at);
  item.append(time);

  if (entry.accountId) {
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = entry.accountId;
    item.append(who);
  }

  const text = document.createElement("span");
  text.textContent = entry.message;
  item.append(text);

  els.log.append(item);
  while (els.log.children.length > 400) els.log.firstElementChild.remove();
  if (els.autoscroll.checked) els.log.scrollTop = els.log.scrollHeight;
}

els.clearLog.addEventListener("click", () => els.log.replaceChildren());

// --- add account ---
els.addAccount.addEventListener("click", () => {
  els.addForm.reset();
  els.addError.hidden = true;
  els.addDialog.showModal();
  els.addForm.elements.id.focus();
});
els.addCancel.addEventListener("click", () => els.addDialog.close());

els.addForm.addEventListener("submit", (event) => {
  // method="dialog" would close before the request resolves, so the submit is
  // handled here and the dialog is closed only on success.
  event.preventDefault();
  const data = Object.fromEntries(new FormData(els.addForm));
  els.addError.hidden = true;

  void withPending("registry:add", els.addSubmit, "Đang thêm…", async () => {
    try {
      await post("/api/accounts", {
        id: String(data.id ?? "").trim(),
        username: String(data.username ?? ""),
        password: String(data.password ?? ""),
        label: String(data.label ?? "").trim(),
        server: String(data.server ?? "").trim(),
      });
      els.addDialog.close();
      els.addForm.reset();
    } catch (error) {
      els.addError.textContent = error instanceof Error ? error.message : String(error);
      els.addError.hidden = false;
    }
  });
});

// Re-render once a second so countdowns stay honest without server chatter.
let latestState = null;
setInterval(() => {
  if (latestState) renderState(latestState);
}, 1000);

function connect() {
  const source = new EventSource("/api/events");

  source.addEventListener("open", () => {
    els.connection.textContent = "đã kết nối";
    els.connection.dataset.state = "open";
  });

  source.addEventListener("message", (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type === "state") {
      latestState = payload.state;
      renderState(payload.state);
    } else if (payload.type === "log") {
      appendLog(payload.entry);
    }
  });

  source.addEventListener("error", () => {
    els.connection.textContent = "mất kết nối — đang thử lại";
    els.connection.dataset.state = "closed";
    // EventSource reconnects on its own; this only reports the gap.
  });
}

connect();
