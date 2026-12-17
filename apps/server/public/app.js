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

const post = async (path, body) => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Yêu cầu thất bại (${response.status})`);
  return data;
};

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

function renderState(state) {
  els.gameId.textContent = state.gameId;
  els.browserMode.textContent = state.headless ? "trình duyệt ẩn" : "trình duyệt hiện";
  const online = state.accounts.filter((account) => account.status === "online").length;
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

  loginBtn.hidden = online;
  loginBtn.disabled = busy || !account.enabled;
  loginBtn.textContent = account.status === "error" ? "Thử lại" : "Đăng nhập";
  logoutBtn.hidden = !online;
  refreshBtn.hidden = !online;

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
  if (!game.inWorld) rows.push(["Trạng thái", "chưa vào thế giới — bạn thao tác trong cửa sổ game"]);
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
  if (task.lastDetail && task.lastOutcome !== "skipped") meta.push(task.lastDetail);
  row.querySelector("[data-meta]").textContent = meta.join(" — ");

  const button = row.querySelector('[data-action="toggle-task"]');
  button.textContent = task.stopping ? "Đang dừng…" : task.running ? "Dừng" : "Chạy";
  button.classList.toggle("btn-danger", task.running && !task.stopping);
  button.disabled =
    task.stopping ||
    !online(account) ||
    (!task.running && task.runsToday >= task.dailyLimit);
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
