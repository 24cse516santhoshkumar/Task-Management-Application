const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

const sessions = new Map();
const clients = new Map();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function ensureDatabase() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR);
  }

  if (!fs.existsSync(DB_FILE)) {
    const demoPassword = hashPassword("password123");
    const db = {
      users: [
        {
          id: crypto.randomUUID(),
          name: "Demo User",
          email: "demo@example.com",
          passwordHash: demoPassword
        }
      ],
      tasks: []
    };
    writeDb(db);
  }
}

function readDb() {
  ensureDatabase();
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}

function writeDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function hashPassword(password) {
  return crypto.createHash("sha256").update(password).digest("hex");
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body is too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

function parseCookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map((cookie) => cookie.trim())
      .filter(Boolean)
      .map((cookie) => {
        const index = cookie.indexOf("=");
        return [cookie.slice(0, index), decodeURIComponent(cookie.slice(index + 1))];
      })
  );
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { userId, createdAt: Date.now() });
  return token;
}

function getCurrentUser(req) {
  const token = parseCookies(req).session;
  const session = token && sessions.get(token);
  if (!session) {
    return null;
  }

  const db = readDb();
  const user = db.users.find((candidate) => candidate.id === session.userId);
  return user ? { id: user.id, name: user.name, email: user.email } : null;
}

function requireUser(req, res) {
  const user = getCurrentUser(req);
  if (!user) {
    sendJson(res, 401, { error: "Authentication required." });
    return null;
  }
  return user;
}

function serializeTask(task) {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt
  };
}

function sendTaskUpdate(userId) {
  const db = readDb();
  const tasks = db.tasks
    .filter((task) => task.ownerId === userId)
    .map(serializeTask)
    .sort(sortTasks);

  const event = `event: tasks\ndata: ${JSON.stringify(tasks)}\n\n`;
  for (const res of clients.get(userId) || []) {
    res.write(event);
  }
}

function sortTasks(a, b) {
  const statusRank = { todo: 0, in_progress: 1, done: 2 };
  const priorityRank = { high: 0, medium: 1, low: 2 };
  return (
    statusRank[a.status] - statusRank[b.status] ||
    priorityRank[a.priority] - priorityRank[b.priority] ||
    String(a.dueDate || "9999-12-31").localeCompare(String(b.dueDate || "9999-12-31")) ||
    String(b.createdAt).localeCompare(String(a.createdAt))
  );
}

function validateTaskPayload(payload, partial = false) {
  const errors = [];
  const statuses = ["todo", "in_progress", "done"];
  const priorities = ["low", "medium", "high"];

  if (!partial || Object.hasOwn(payload, "title")) {
    if (!payload.title || String(payload.title).trim().length < 2) {
      errors.push("Title must be at least 2 characters.");
    }
  }

  if (Object.hasOwn(payload, "status") && !statuses.includes(payload.status)) {
    errors.push("Status is invalid.");
  }

  if (Object.hasOwn(payload, "priority") && !priorities.includes(payload.priority)) {
    errors.push("Priority is invalid.");
  }

  return errors;
}

async function handleApi(req, res, url) {
  try {
    if (url.pathname === "/api/auth/register" && req.method === "POST") {
      const body = await parseBody(req);
      const name = String(body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");

      if (name.length < 2 || !email.includes("@") || password.length < 6) {
        sendJson(res, 400, { error: "Enter a name, valid email, and password with at least 6 characters." });
        return;
      }

      const db = readDb();
      if (db.users.some((user) => user.email === email)) {
        sendJson(res, 409, { error: "An account with this email already exists." });
        return;
      }

      const user = {
        id: crypto.randomUUID(),
        name,
        email,
        passwordHash: hashPassword(password)
      };
      db.users.push(user);
      writeDb(db);

      const token = createSession(user.id);
      res.setHeader("Set-Cookie", `session=${token}; HttpOnly; SameSite=Lax; Path=/`);
      sendJson(res, 201, { user: { id: user.id, name: user.name, email: user.email } });
      return;
    }

    if (url.pathname === "/api/auth/login" && req.method === "POST") {
      const body = await parseBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const passwordHash = hashPassword(String(body.password || ""));
      const db = readDb();
      const user = db.users.find((candidate) => candidate.email === email && candidate.passwordHash === passwordHash);

      if (!user) {
        sendJson(res, 401, { error: "Email or password is incorrect." });
        return;
      }

      const token = createSession(user.id);
      res.setHeader("Set-Cookie", `session=${token}; HttpOnly; SameSite=Lax; Path=/`);
      sendJson(res, 200, { user: { id: user.id, name: user.name, email: user.email } });
      return;
    }

    if (url.pathname === "/api/auth/logout" && req.method === "POST") {
      const token = parseCookies(req).session;
      if (token) {
        sessions.delete(token);
      }
      res.setHeader("Set-Cookie", "session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === "/api/me" && req.method === "GET") {
      const user = getCurrentUser(req);
      sendJson(res, 200, { user });
      return;
    }

    if (url.pathname === "/api/tasks/stream" && req.method === "GET") {
      const user = requireUser(req, res);
      if (!user) {
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive"
      });
      res.write("retry: 3000\n\n");

      if (!clients.has(user.id)) {
        clients.set(user.id, new Set());
      }
      clients.get(user.id).add(res);
      sendTaskUpdate(user.id);

      req.on("close", () => {
        clients.get(user.id)?.delete(res);
      });
      return;
    }

    if (url.pathname === "/api/tasks" && req.method === "GET") {
      const user = requireUser(req, res);
      if (!user) {
        return;
      }
      const db = readDb();
      const tasks = db.tasks.filter((task) => task.ownerId === user.id).map(serializeTask).sort(sortTasks);
      sendJson(res, 200, { tasks });
      return;
    }

    if (url.pathname === "/api/tasks" && req.method === "POST") {
      const user = requireUser(req, res);
      if (!user) {
        return;
      }
      const body = await parseBody(req);
      const errors = validateTaskPayload(body);
      if (errors.length) {
        sendJson(res, 400, { error: errors.join(" ") });
        return;
      }

      const now = new Date().toISOString();
      const task = {
        id: crypto.randomUUID(),
        ownerId: user.id,
        title: String(body.title).trim(),
        description: String(body.description || "").trim(),
        status: body.status || "todo",
        priority: body.priority || "medium",
        dueDate: body.dueDate || "",
        createdAt: now,
        updatedAt: now
      };

      const db = readDb();
      db.tasks.push(task);
      writeDb(db);
      sendTaskUpdate(user.id);
      sendJson(res, 201, { task: serializeTask(task) });
      return;
    }

    const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (taskMatch && ["PUT", "DELETE"].includes(req.method)) {
      const user = requireUser(req, res);
      if (!user) {
        return;
      }

      const db = readDb();
      const task = db.tasks.find((candidate) => candidate.id === taskMatch[1] && candidate.ownerId === user.id);
      if (!task) {
        sendJson(res, 404, { error: "Task not found." });
        return;
      }

      if (req.method === "DELETE") {
        db.tasks = db.tasks.filter((candidate) => candidate.id !== task.id);
        writeDb(db);
        sendTaskUpdate(user.id);
        sendJson(res, 200, { ok: true });
        return;
      }

      const body = await parseBody(req);
      const errors = validateTaskPayload(body, true);
      if (errors.length) {
        sendJson(res, 400, { error: errors.join(" ") });
        return;
      }

      task.title = Object.hasOwn(body, "title") ? String(body.title).trim() : task.title;
      task.description = Object.hasOwn(body, "description") ? String(body.description || "").trim() : task.description;
      task.status = Object.hasOwn(body, "status") ? body.status : task.status;
      task.priority = Object.hasOwn(body, "priority") ? body.priority : task.priority;
      task.dueDate = Object.hasOwn(body, "dueDate") ? body.dueDate || "" : task.dueDate;
      task.updatedAt = new Date().toISOString();

      writeDb(db);
      sendTaskUpdate(user.id);
      sendJson(res, 200, { task: serializeTask(task) });
      return;
    }

    sendJson(res, 404, { error: "Route not found." });
  } catch (error) {
    sendJson(res, 400, { error: error.message || "Request failed." });
  }
}

function serveStatic(req, res, url) {
  const requestedPath = url.pathname === "/" ? "/index.html" : url.pathname;
  const normalizedPath = path.normalize(decodeURIComponent(requestedPath)).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, normalizedPath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      fs.readFile(path.join(PUBLIC_DIR, "index.html"), (fallbackError, fallbackContent) => {
        if (fallbackError) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        res.writeHead(200, { "Content-Type": mimeTypes[".html"] });
        res.end(fallbackContent);
      });
      return;
    }

    const contentType = mimeTypes[path.extname(filePath)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": contentType });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname.startsWith("/api/")) {
    handleApi(req, res, url);
    return;
  }

  serveStatic(req, res, url);
});

ensureDatabase();
server.listen(PORT, () => {
  console.log(`Task management app running at http://localhost:${PORT}`);
  console.log("Demo login: demo@example.com / password123");
});
