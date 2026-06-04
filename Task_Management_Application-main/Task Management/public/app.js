const state = {
  user: null,
  tasks: [],
  isRegistering: false,
  stream: null
};

const authView = document.querySelector("#auth-view");
const appView = document.querySelector("#app-view");
const authForm = document.querySelector("#auth-form");
const authTitle = document.querySelector("#auth-title");
const authError = document.querySelector("#auth-error");
const toggleAuth = document.querySelector("#toggle-auth");
const nameField = document.querySelector("#name-field");
const userName = document.querySelector("#user-name");
const logoutButton = document.querySelector("#logout");
const taskForm = document.querySelector("#task-form");
const taskError = document.querySelector("#task-error");
const cancelEdit = document.querySelector("#cancel-edit");
const board = document.querySelector("#board");
const searchInput = document.querySelector("#search");
const filterStatus = document.querySelector("#filter-status");

const fields = {
  name: document.querySelector("#name"),
  email: document.querySelector("#email"),
  password: document.querySelector("#password"),
  id: document.querySelector("#task-id"),
  title: document.querySelector("#title"),
  description: document.querySelector("#description"),
  status: document.querySelector("#status"),
  priority: document.querySelector("#priority"),
  dueDate: document.querySelector("#due-date")
};

const columns = [
  { id: "todo", label: "To do" },
  { id: "in_progress", label: "In progress" },
  { id: "done", label: "Done" }
];

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "Request failed.");
  }
  return payload;
}

function setAuthenticated(user) {
  state.user = user;
  authView.classList.toggle("hidden", Boolean(user));
  appView.classList.toggle("hidden", !user);
  userName.textContent = user ? `${user.name} (${user.email})` : "";

  if (user) {
    connectTaskStream();
    loadTasks();
  } else {
    state.tasks = [];
    state.stream?.close();
    renderBoard();
  }
}

async function loadCurrentUser() {
  const { user } = await api("/api/me");
  setAuthenticated(user);
}

async function loadTasks() {
  const { tasks } = await api("/api/tasks");
  state.tasks = tasks;
  renderBoard();
}

function connectTaskStream() {
  state.stream?.close();
  state.stream = new EventSource("/api/tasks/stream");
  state.stream.addEventListener("tasks", (event) => {
    state.tasks = JSON.parse(event.data);
    renderBoard();
  });
}

function renderBoard() {
  const query = searchInput.value.trim().toLowerCase();
  const status = filterStatus.value;
  const filteredTasks = state.tasks.filter((task) => {
    const matchesSearch = `${task.title} ${task.description}`.toLowerCase().includes(query);
    const matchesStatus = status === "all" || task.status === status;
    return matchesSearch && matchesStatus;
  });

  board.innerHTML = columns
    .map((column) => {
      const tasks = filteredTasks.filter((task) => task.status === column.id);
      return `
        <article class="column">
          <h2>${column.label}<span class="count-badge">${tasks.length}</span></h2>
          ${
            tasks.length
              ? tasks.map(renderTaskCard).join("")
              : `<div class="empty-state">No tasks here</div>`
          }
        </article>
      `;
    })
    .join("");

  document.querySelector("#total-count").textContent = state.tasks.length;
  document.querySelector("#done-count").textContent = state.tasks.filter((task) => task.status === "done").length;
  document.querySelector("#urgent-count").textContent = state.tasks.filter((task) => task.priority === "high").length;
}

function renderTaskCard(task) {
  return `
    <article class="task-card" data-task-id="${task.id}">
      <div>
        <h3>${escapeHtml(task.title)}</h3>
        ${task.description ? `<p>${escapeHtml(task.description)}</p>` : ""}
      </div>
      <div class="task-meta">
        <span class="priority ${task.priority}">${labelPriority(task.priority)}</span>
        ${task.dueDate ? `<span class="due-date">Due ${formatDate(task.dueDate)}</span>` : ""}
      </div>
      <div class="task-actions">
        <select data-action="status" aria-label="Update task status">
          ${columns.map((column) => `<option value="${column.id}" ${task.status === column.id ? "selected" : ""}>${column.label}</option>`).join("")}
        </select>
        <div>
          <button class="icon-button" type="button" data-action="edit" title="Edit task">Edit</button>
          <button class="icon-button" type="button" data-action="delete" title="Delete task">Delete</button>
        </div>
      </div>
    </article>
  `;
}

function labelPriority(priority) {
  return `${priority.charAt(0).toUpperCase()}${priority.slice(1)}`;
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(`${value}T00:00:00`));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function resetTaskForm() {
  taskForm.reset();
  fields.id.value = "";
  fields.priority.value = "medium";
  fields.status.value = "todo";
  document.querySelector("#save-task").textContent = "Add task";
  cancelEdit.classList.add("hidden");
  taskError.textContent = "";
}

toggleAuth.addEventListener("click", () => {
  state.isRegistering = !state.isRegistering;
  authTitle.textContent = state.isRegistering ? "Create account" : "Welcome back";
  toggleAuth.textContent = state.isRegistering ? "Sign in instead" : "Create account";
  nameField.classList.toggle("hidden", !state.isRegistering);
  fields.password.autocomplete = state.isRegistering ? "new-password" : "current-password";
  authForm.querySelector(".primary-button").textContent = state.isRegistering ? "Create account" : "Sign in";
  authError.textContent = "";
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authError.textContent = "";

  try {
    const endpoint = state.isRegistering ? "/api/auth/register" : "/api/auth/login";
    const payload = {
      email: fields.email.value,
      password: fields.password.value
    };
    if (state.isRegistering) {
      payload.name = fields.name.value;
    }

    const { user } = await api(endpoint, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    authForm.reset();
    setAuthenticated(user);
  } catch (error) {
    authError.textContent = error.message;
  }
});

logoutButton.addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST", body: "{}" });
  setAuthenticated(null);
});

taskForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  taskError.textContent = "";

  const payload = {
    title: fields.title.value,
    description: fields.description.value,
    status: fields.status.value,
    priority: fields.priority.value,
    dueDate: fields.dueDate.value
  };

  try {
    if (fields.id.value) {
      await api(`/api/tasks/${fields.id.value}`, {
        method: "PUT",
        body: JSON.stringify(payload)
      });
    } else {
      await api("/api/tasks", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    }
    resetTaskForm();
  } catch (error) {
    taskError.textContent = error.message;
  }
});

cancelEdit.addEventListener("click", resetTaskForm);

board.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) {
    return;
  }

  const card = button.closest(".task-card");
  const task = state.tasks.find((candidate) => candidate.id === card?.dataset.taskId);
  if (!task) {
    return;
  }

  if (button.dataset.action === "edit") {
    fields.id.value = task.id;
    fields.title.value = task.title;
    fields.description.value = task.description;
    fields.status.value = task.status;
    fields.priority.value = task.priority;
    fields.dueDate.value = task.dueDate;
    document.querySelector("#save-task").textContent = "Save task";
    cancelEdit.classList.remove("hidden");
    fields.title.focus();
  }

  if (button.dataset.action === "delete") {
    await api(`/api/tasks/${task.id}`, { method: "DELETE" });
  }
});

board.addEventListener("change", async (event) => {
  if (event.target.dataset.action !== "status") {
    return;
  }

  const card = event.target.closest(".task-card");
  const task = state.tasks.find((candidate) => candidate.id === card?.dataset.taskId);
  if (!task) {
    return;
  }

  await api(`/api/tasks/${task.id}`, {
    method: "PUT",
    body: JSON.stringify({ status: event.target.value })
  });
});

searchInput.addEventListener("input", renderBoard);
filterStatus.addEventListener("change", renderBoard);

loadCurrentUser().catch(() => setAuthenticated(null));
