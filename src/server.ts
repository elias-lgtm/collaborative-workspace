import cors from "cors";
import express from "express";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Server, Socket } from "socket.io";
import { z } from "zod";

type Column = "backlog" | "in_progress" | "done";
type Task = {
  id: string;
  title: string;
  column: Column;
  assignee: string | null;
  updatedAt: string;
  revision: number;
};
type Workspace = { id: string; tasks: Map<string, Task>; revision: number };

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(",") ?? "*" }));
app.use(express.json({ limit: "32kb" }));

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: process.env.CLIENT_ORIGIN?.split(",") ?? "*", methods: ["GET", "POST"] }
});

const workspaces = new Map<string, Workspace>();
const roomName = (id: string) => `workspace:${id}`;

function getWorkspace(id: string): Workspace {
  let workspace = workspaces.get(id);
  if (!workspace) {
    workspace = { id, tasks: new Map(), revision: 0 };
    workspaces.set(id, workspace);
  }
  return workspace;
}

function snapshot(workspace: Workspace) {
  return {
    workspaceId: workspace.id,
    revision: workspace.revision,
    tasks: [...workspace.tasks.values()].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  };
}

const idSchema = z.string().trim().min(1).max(80);
const createTaskSchema = z.object({
  workspaceId: idSchema,
  title: z.string().trim().min(2).max(160),
  assignee: z.string().trim().max(80).nullable().optional()
});
const moveTaskSchema = z.object({
  workspaceId: idSchema,
  taskId: idSchema,
  column: z.enum(["backlog", "in_progress", "done"]),
  expectedRevision: z.number().int().nonnegative()
});
const updateTaskSchema = z.object({
  workspaceId: idSchema,
  taskId: idSchema,
  title: z.string().trim().min(2).max(160),
  expectedRevision: z.number().int().nonnegative()
});
const deleteTaskSchema = z.object({
  workspaceId: idSchema,
  taskId: idSchema,
  expectedRevision: z.number().int().nonnegative()
});

function emitSnapshot(workspace: Workspace) {
  io.to(roomName(workspace.id)).emit("workspace:changed", snapshot(workspace));
}

function reportError(socket: Socket, message: string) {
  socket.emit("operation:error", { message });
}

io.on("connection", (socket) => {
  socket.on("workspace:join", (raw: unknown) => {
    const parsed = z.object({ workspaceId: idSchema }).safeParse(raw);
    if (!parsed.success) return reportError(socket, "Invalid workspace ID.");
    const id = parsed.data.workspaceId;
    for (const room of socket.rooms) {
      if (room.startsWith("workspace:")) socket.leave(room);
    }
    socket.join(roomName(id));
    socket.emit("workspace:state", snapshot(getWorkspace(id)));
  });

  socket.on("task:create", (raw: unknown) => {
    const parsed = createTaskSchema.safeParse(raw);
    if (!parsed.success) return reportError(socket, "Task title or workspace ID is invalid.");
    const data = parsed.data;
    const workspace = getWorkspace(data.workspaceId);
    const task: Task = {
      id: randomUUID(),
      title: data.title,
      column: "backlog",
      assignee: data.assignee ?? null,
      updatedAt: new Date().toISOString(),
      revision: ++workspace.revision
    };
    workspace.tasks.set(task.id, task);
    emitSnapshot(workspace);
  });

  socket.on("task:move", (raw: unknown) => {
    const parsed = moveTaskSchema.safeParse(raw);
    if (!parsed.success) return reportError(socket, "Invalid task move request.");
    const data = parsed.data;
    const workspace = getWorkspace(data.workspaceId);
    const task = workspace.tasks.get(data.taskId);
    if (!task) return reportError(socket, "Task was not found.");
    if (data.expectedRevision !== workspace.revision) {
      socket.emit("operation:conflict", snapshot(workspace));
      return;
    }
    task.column = data.column;
    task.updatedAt = new Date().toISOString();
    task.revision = ++workspace.revision;
    emitSnapshot(workspace);
  });

  socket.on("task:update", (raw: unknown) => {
    const parsed = updateTaskSchema.safeParse(raw);
    if (!parsed.success) return reportError(socket, "Invalid task update.");
    const data = parsed.data;
    const workspace = getWorkspace(data.workspaceId);
    const task = workspace.tasks.get(data.taskId);
    if (!task) return reportError(socket, "Task was not found.");
    if (data.expectedRevision !== workspace.revision) {
      socket.emit("operation:conflict", snapshot(workspace));
      return;
    }
    task.title = data.title;
    task.updatedAt = new Date().toISOString();
    task.revision = ++workspace.revision;
    emitSnapshot(workspace);
  });

  socket.on("task:delete", (raw: unknown) => {
    const parsed = deleteTaskSchema.safeParse(raw);
    if (!parsed.success) return reportError(socket, "Invalid task deletion request.");
    const data = parsed.data;
    const workspace = getWorkspace(data.workspaceId);
    if (!workspace.tasks.has(data.taskId)) return reportError(socket, "Task was not found.");
    if (data.expectedRevision !== workspace.revision) {
      socket.emit("operation:conflict", snapshot(workspace));
      return;
    }
    workspace.tasks.delete(data.taskId);
    workspace.revision += 1;
    emitSnapshot(workspace);
  });
});

app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.get("/api/workspaces/:workspaceId", (req, res) => {
  const parsed = idSchema.safeParse(req.params.workspaceId);
  if (!parsed.success) return res.status(400).json({ message: "Invalid workspace ID." });
  return res.json(snapshot(getWorkspace(parsed.data)));
});

const port = Number(process.env.PORT ?? 4000);
httpServer.listen(port, () => {
  console.log(`Collaborative workspace server listening on :${port}`);
});
