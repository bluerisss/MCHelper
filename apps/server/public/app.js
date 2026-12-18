// Control panel client. Plain modules on purpose: no build step, no bundler,
// and the whole thing is served from the local orchestrator.

const els = {
  accounts: document.getElementById("accounts"),
  accountsEmpty: document.getElementById("accounts-empty"),
  gameId: document.getElementById("game-id"),
  browserMode: document.getElementById("browser-mode"),
  onlineCount: document.getElementById("online-count"),
  connection: document.getElementById("connection"),
  addAccount: document.getElementById("add-account"),
  addDialog: document.getElementById("add-dialog"),
  addForm: document.getElementById("add-form"),
  addCancel: document.getElementById("add-cancel"),
  addSubmit: document.getElementById("add-submit"),
  addError: document.getElementById("add-error"),
};

const accountTemplate = document.getElementById("account-template");
const taskTemplate = document.getElementById("task-template");

/** Rows are reused across renders so focus and scroll position survive. */
const rows = new Map();
/** Actions in flight, so a double click cannot fire two logins. */
const pending = new Set();
/** Which accounts are expanded, and which task's log each is showing. */
const expanded = new Set();
const logFilter = new Map();

/**
 * Log lines kept per account.
 *
 * The server streams one flat list; the UI needs them split so each account
 * shows only its own, and can narrow further to a single task. Keeping the
 * split here rather than asking the server per view means switching filters
 * is instant and needs no round trip.
 */
const logs = new Map();
const GLOBAL = "__global__";
const MAX_LINES = 300;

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

let canReveal = true;
let registryWritable = false;
let latestState = null;

// --- helpers ---------------------------------------------------------------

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
    pushLog({
      at: new Date().toISOString(),
      level: "error",
      accountId: key.split(":")[0] ?? null,
      taskId: null,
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
  return Number.isNaN(date.getTime()) ? "--:--:--" : date.toLocaleTimeString("vi-VN", { hour12: false });
};

const online = (account) => account.status === "online";

// --- state render ----------------------------------------------------------

function renderState(state) {
  canReveal = state.canReveal;
  registryWritable = state.registryWritable;
  els.addAccount.hidden = !state.registryWritable;
  els.gameId.textContent = state.gameId;

  const up = state.accounts.filter((account) => account.status === "online").length;
  const shown = state.accounts.filter((account) => account.visible).length;
  els.browserMode.textContent = state.canReveal ? `${shown} cửa sổ đang mở` : "không có màn hình";
  els.onlineCount.textContent = `${up}/${state.accounts.length} đang chạy`;
  els.accountsEmpty.hidden = state.accounts.length > 0;

  const seen = new Set();
  for (const account of state.accounts) {
    seen.add(account.accountId);
    let row = rows.get(account.accountId);
    if (!row) {
      row = accountTemplate.content.firstElementChild.cloneNode(true);
      rows.set(account.accountId, row);
      els.accounts.append(row);
      wireRow(row, account.accountId);
    }
    renderRow(row, account);
  }
  for (const [id, row] of rows) {
    if (!seen.has(id)) {
      row.remove();
      rows.delete(id);
      logs.delete(id);
    }
  }
}

function wireRow(row, accountId) {
  const action = (name, label, fn) =>
    row.querySelector(`[data-action="${name}"]`).addEventListener("click", (event) =>
      withPending(`${accountId}:${name}`, event.currentTarget, label, fn),
    );

  row.querySelector('[data-action="expand"]').addEventListener("click", () => {
    if (expanded.has(accountId)) expanded.delete(accountId);
    else expanded.add(accountId);
    if (latestState) renderState(latestState);
  });

  action("login", "Đang mở…", () => post(`/api/accounts/${accountId}/login`));
  action("reveal", "Đang mở…", () => post(`/api/accounts/${accountId}/reveal`));
  action("hide", "Đang ẩn…", () => post(`/api/accounts/${accountId}/hide`));
  action("logout", "Đang đóng…", () => post(`/api/accounts/${accountId}/logout`));
  action("refresh", "…", () => post(`/api/accounts/${accountId}/refresh`));

  // "⋯" just expands the row: everything else lives in the detail panel.
  row.querySelector('[data-action="more"]').addEventListener("click", () => {
    expanded.add(accountId);
    if (latestState) renderState(latestState);
  });

  row.querySelector('[data-action="log-all"]').addEventListener("click", () => {
    logFilter.delete(accountId);
    if (latestState) renderState(latestState);
  });

  row.querySelector('[data-action="remove"]').addEventListener("click", (event) => {
    const label = row.querySelector("[data-label]")?.textContent ?? accountId;
    if (!confirm(`Xoá "${label}" khỏi danh sách?\n\nTài khoản trong game không bị ảnh hưởng.`)) return;
    return withPending(`${accountId}:remove`, event.currentTarget, "…", () =>
      request("DELETE", `/api/accounts/${accountId}`),
    );
  });
}

function renderRow(row, account) {
  const isOpen = expanded.has(account.accountId);
  const isOnline = online(account);
  const busy = account.status === "connecting";

  row.dataset.expanded = String(isOpen);
  row.querySelector('[data-action="expand"]').setAttribute("aria-expanded", String(isOpen));
  row.querySelector("[data-dot]").dataset.state = account.status;

  const name = account.game?.characterName;
  const level = account.game?.level;
  row.querySelector("[data-label]").textContent = name ? `${name}${level ? ` · LV${level}` : ""}` : account.label;

  const sub = [account.accountId];
  if (account.server) sub.push(account.server);
  if (!account.enabled) sub.push("đã tắt");
  row.querySelector("[data-subtitle]").textContent = sub.join(" · ");

  const where = account.game?.location
    ? `${account.game.location}${account.visible ? " · cửa sổ đang mở" : ""}`
    : isOnline
      ? account.visible ? "cửa sổ đang mở" : "chạy ngầm"
      : STATUS_LABEL[account.status] ?? "";
  row.querySelector("[data-where]").textContent = where;

  const error = row.querySelector("[data-error]");
  error.textContent = account.error ?? "";
  error.hidden = !account.error;

  renderChips(row.querySelector("[data-chips]"), account);

  const loginBtn = row.querySelector('[data-action="login"]');
  const revealBtn = row.querySelector('[data-action="reveal"]');
  loginBtn.hidden = isOnline;
  loginBtn.disabled = busy || !account.enabled;
  loginBtn.textContent = account.status === "error" ? "Thử lại" : "Đăng nhập";
  revealBtn.hidden = !isOnline || !canReveal;
  revealBtn.disabled = account.moving;
  revealBtn.textContent = account.moving ? "Đang mở…" : "Hiện phiên";
  revealBtn.title = account.visible ? "Đưa cửa sổ lên trước" : "Mở cửa sổ cho phiên đang chạy ngầm";

  row.querySelector("[data-detail]").hidden = !isOpen;
  if (isOpen) renderDetail(row, account);
}

/** Compact per-task summary, so one row still reads at a glance with many tasks. */
function renderChips(host, account) {
  const existing = new Map([...host.children].map((node) => [node.dataset.taskId, node]));

  for (const task of account.tasks) {
    let chip = existing.get(task.taskId);
    if (!chip) {
      chip = document.createElement("button");
      chip.type = "button";
      chip.className = "task-chip";
      chip.dataset.taskId = task.taskId;
      chip.innerHTML = '<span class="chip-label"></span><span class="chip-count"></span>';
      chip.addEventListener("click", () => {
        expanded.add(account.accountId);
        logFilter.set(account.accountId, task.taskId);
        if (latestState) renderState(latestState);
      });
      host.append(chip);
    }
    existing.delete(task.taskId);

    const done = task.exhausted || task.runsToday >= task.dailyLimit;
    chip.dataset.running = String(task.running);
    chip.dataset.state = task.lastOutcome === "failed" ? "failed" : done ? "done" : "idle";
    chip.querySelector(".chip-label").textContent = shortTaskName(task.displayName);
    // A finished task shows a tick instead of a count: the number is no
    // longer the useful fact about it.
    chip.querySelector(".chip-count").textContent = done ? "✓" : `${task.runsToday}/${task.dailyLimit}`;
    chip.title = `${task.displayName} — ${
      task.running ? "đang chạy" : done ? "xong hôm nay" : "đang dừng"
    } (${task.runsToday}/${task.dailyLimit})`;
  }
  for (const orphan of existing.values()) orphan.remove();
}

/** "Đấu pet (pet arena)" -> "Đấu pet": chips have no room for a gloss. */
const shortTaskName = (name) => name.replace(/\s*\(.*\)\s*$/, "").trim();

// --- detail panel ----------------------------------------------------------

function renderDetail(row, account) {
  renderTasks(row.querySelector("[data-tasks]"), account);
  renderFacts(row.querySelector("[data-facts]"), account);
  renderLog(row, account);

  const isOnline = online(account);
  const toggle = (name, visible, disabled = false) => {
    const button = row.querySelector(`[data-action="${name}"]`);
    button.hidden = !visible;
    button.disabled = disabled;
  };
  toggle("logout", isOnline, account.moving);
  toggle("hide", isOnline && account.visible && canReveal, account.moving);
  toggle("refresh", isOnline, account.moving);
  toggle("remove", registryWritable && !isOnline && account.status !== "connecting");
}

function renderFacts(list, account) {
  const game = account.game;
  if (!online(account) || !game) {
    list.hidden = true;
    list.replaceChildren();
    return;
  }

  const entries = [];
  if (!game.inWorld) entries.push(["Trạng thái", "chưa vào thế giới — bấm Hiện phiên để thao tác"]);
  for (const [key, value] of Object.entries(game.extra ?? {})) entries.push([key, value]);
  if (game.openWindows?.length) entries.push(["Cửa sổ đang mở", game.openWindows.join(", ")]);

  list.hidden = entries.length === 0;
  list.replaceChildren(
    ...entries.flatMap(([key, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = key;
      const dd = document.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
}

function renderTasks(host, account) {
  const existing = new Map([...host.children].map((node) => [node.dataset.taskId, node]));

  for (const task of account.tasks) {
    let node = existing.get(task.taskId);
    if (!node) {
      node = taskTemplate.content.firstElementChild.cloneNode(true);
      node.dataset.taskId = task.taskId;
      host.append(node);
      wireTask(node, account.accountId, task.taskId);
    }
    existing.delete(task.taskId);
    renderTask(node, task, account);
  }
  for (const orphan of existing.values()) orphan.remove();
}

function wireTask(node, accountId, taskId) {
  node.querySelector('[data-action="pick-task"]').addEventListener("click", () => {
    // Clicking the selected task again clears the filter.
    if (logFilter.get(accountId) === taskId) logFilter.delete(accountId);
    else logFilter.set(accountId, taskId);
    if (latestState) renderState(latestState);
  });

  node.querySelector('[data-action="toggle-task"]').addEventListener("click", (event) => {
    const action = node.dataset.running === "true" ? "stop" : "start";
    withPending(`${accountId}:${taskId}`, event.currentTarget, "…", () =>
      post(`/api/accounts/${accountId}/tasks/${taskId}/${action}`),
    );
  });

  wireChoices(node, accountId, taskId);
}

function renderTask(node, task, account) {
  const done = task.exhausted || task.runsToday >= task.dailyLimit;
  node.dataset.running = String(task.running);
  node.dataset.done = String(done);
  node.dataset.selected = String(logFilter.get(account.accountId) === task.taskId);
  node.querySelector("[data-name]").textContent = shortTaskName(task.displayName);
  node.querySelector("[data-quota]").textContent = `${task.runsToday}/${task.dailyLimit}`;

  const tag = node.querySelector("[data-tag]");
  tag.hidden = !done;
  if (done) tag.textContent = "xong hôm nay";

  const meta = [];
  if (task.stopping) meta.push("đang dừng…");
  else if (task.running) {
    const wait = formatRelative(task.nextEligibleAt);
    meta.push(wait ? `đang chạy · lượt sau sau ${wait}` : "đang chạy · sẵn sàng");
  } else if (done) meta.push("đã xong, mai chạy lại");
  else if (task.lastOutcome) meta.push(`lần cuối: ${OUTCOME_LABEL[task.lastOutcome] ?? task.lastOutcome}`);
  else meta.push("chưa chạy hôm nay");

  if (task.configurable) {
    meta.push(task.selectedCount === 0 ? "chưa chọn mục nào" : `${task.selectedCount} mục đã chọn`);
  }
  if (task.lastDetail && task.lastOutcome !== "skipped") meta.push(task.lastDetail);
  node.querySelector("[data-meta]").textContent = meta.join(" — ");

  if (task.optionsSchema) schemas.set(`${account.accountId}:${task.taskId}`, task.optionsSchema);

  const gear = node.querySelector('[data-action="toggle-choices"]');
  gear.hidden = !task.configurable || !online(account);

  const button = node.querySelector('[data-action="toggle-task"]');
  button.textContent = task.stopping ? "Đang dừng…" : task.running ? "Dừng" : "Chạy";
  button.classList.toggle("btn-danger", task.running && !task.stopping);
  button.disabled = task.stopping || !online(account) || (!task.running && done);
  button.title = !task.running && done ? "Đã hết lượt hôm nay" : "";
}

// --- per-task choices ------------------------------------------------------
// Choices are read from the live game on demand rather than kept in state: the
// list depends on the character, and it only matters while the panel is open.
// `pendingSelection` holds unsaved ticks so a state refresh cannot wipe what
// the operator is in the middle of choosing.
const pendingSelection = new Map();
/** The task's settings shape, learned from the state and used when saving. */
const schemas = new Map();

function wireChoices(node, accountId, taskId) {
  const key = `${accountId}:${taskId}`;
  const panel = node.querySelector("[data-choices]");
  const list = node.querySelector("[data-choice-list]");
  const hint = node.querySelector("[data-choices-hint]");
  const limitRow = node.querySelector("[data-limit-row]");
  const limitInput = node.querySelector("[data-limit-input]");

  node.querySelector('[data-action="toggle-choices"]').addEventListener("click", async (event) => {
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
      const schema = schemas.get(key) ?? { choicesKey: "choices" };
      const saved = data.selected?.[schema.choicesKey];
      const selected = new Set(Array.isArray(saved) ? saved : []);
      pendingSelection.set(key, selected);

      // The limit control only exists for tasks that declare one.
      if (schema.limit) {
        limitRow.hidden = false;
        node.querySelector("[data-limit-label]").textContent = schema.limit.label;
        limitInput.max = String(schema.limit.max);
        const current = data.selected?.[schema.limit.key];
        limitInput.value = typeof current === "number" ? String(current) : "";
      } else {
        limitRow.hidden = true;
      }

      if (data.choices.length === 0) {
        hint.textContent = "Game không trả về mục nào (có thể mọi ô đang bận).";
        return;
      }
      hint.hidden = true;
      list.replaceChildren(...data.choices.map((choice) => renderChoice(choice, selected, key)));
    });
  });

  node.querySelector('[data-action="choices-all"]').addEventListener("click", () => {
    for (const input of list.querySelectorAll("input:not(:disabled)")) {
      input.checked = true;
      input.dispatchEvent(new Event("change"));
    }
  });
  node.querySelector('[data-action="choices-none"]').addEventListener("click", () => {
    for (const input of list.querySelectorAll("input")) {
      input.checked = false;
      input.dispatchEvent(new Event("change"));
    }
  });
  node.querySelector('[data-action="choices-save"]').addEventListener("click", (event) =>
    withPending(`${key}:save`, event.currentTarget, "Đang lưu…", async () => {
      const schema = schemas.get(key) ?? { choicesKey: "choices" };
      const payload = { [schema.choicesKey]: [...(pendingSelection.get(key) ?? [])] };
      if (schema.limit) {
        const raw = Number.parseInt(limitInput.value, 10);
        // Blank means "no limit", so the key is simply omitted.
        if (Number.isInteger(raw) && raw > 0) payload[schema.limit.key] = Math.min(raw, schema.limit.max);
      }
      await post(`/api/accounts/${accountId}/tasks/${taskId}/options`, payload);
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

// --- logs ------------------------------------------------------------------

function pushLog(entry) {
  const bucket = entry.accountId ?? GLOBAL;
  const list = logs.get(bucket) ?? [];
  list.push(entry);
  while (list.length > MAX_LINES) list.shift();
  logs.set(bucket, list);

  // Only the affected row needs redrawing; a full re-render would fight the
  // operator's scroll position in every other open log.
  const row = rows.get(bucket);
  if (row && expanded.has(bucket)) {
    const account = latestState?.accounts.find((candidate) => candidate.accountId === bucket);
    if (account) renderLog(row, account);
  }
}

function renderLog(row, account) {
  const host = row.querySelector("[data-log]");
  const taskId = logFilter.get(account.accountId) ?? null;
  const all = logs.get(account.accountId) ?? [];
  const lines = taskId === null ? all : all.filter((entry) => entry.taskId === taskId);

  const task = account.tasks.find((candidate) => candidate.taskId === taskId);
  row.querySelector("[data-log-scope]").textContent = task ? `· ${shortTaskName(task.displayName)}` : "";
  row.querySelector('[data-action="log-all"]').hidden = taskId === null;

  // Only stick to the bottom when already there, so reading back is not undone.
  const atBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 24;
  host.replaceChildren();

  if (lines.length === 0) {
    const empty = document.createElement("li");
    empty.className = "log-empty";
    empty.textContent = taskId === null ? "Chưa có nhật ký." : "Task này chưa có nhật ký.";
    host.append(empty);
    return;
  }

  for (const entry of lines) {
    const item = document.createElement("li");
    item.dataset.level = entry.level;

    const time = document.createElement("time");
    time.dateTime = entry.at;
    time.textContent = formatTime(entry.at);
    item.append(time);

    // The task name is only worth a column when the log is not already
    // filtered down to one task.
    if (taskId === null && entry.taskId) {
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = entry.taskId;
      item.append(who);
    }

    const text = document.createElement("span");
    text.textContent = entry.message;
    item.append(text);
    host.append(item);
  }

  if (atBottom) host.scrollTop = host.scrollHeight;
}

// --- add account -----------------------------------------------------------

els.addAccount.addEventListener("click", () => {
  els.addForm.reset();
  els.addError.hidden = true;
  els.addDialog.showModal();
  els.addForm.elements.id.focus();
});
els.addCancel.addEventListener("click", () => els.addDialog.close());

els.addForm.addEventListener("submit", (event) => {
  // The dialog is closed only on success, so a rejection stays on screen.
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
      pushLog(payload.entry);
    }
  });

  source.addEventListener("error", () => {
    els.connection.textContent = "mất kết nối — đang thử lại";
    els.connection.dataset.state = "closed";
    // EventSource reconnects on its own; this only reports the gap.
  });
}

connect();
