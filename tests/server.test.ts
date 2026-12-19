import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { io, type Socket } from "socket.io-client";

let serverProcess: ChildProcess;
let baseUrl: string;
const clients: Socket[] = [];

async function getFreePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not get a free port.");
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return;
    } catch {
      // The child process may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Test server did not become ready.");
}

function connectClient(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(baseUrl, { transports: ["websocket"], reconnection: false, timeout: 5_000 });
    clients.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (error) => reject(error));
  });
}

function nextEvent<T>(socket: Socket, event: string, timeoutMs = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

async function joinWorkspace(socket: Socket, workspaceId: string) {
  const state = nextEvent<{ workspaceId: string; revision: number; tasks: unknown[] }>(socket, "workspace:state");
  socket.emit("workspace:join", { workspaceId });
  return state;
}

before(async () => {
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), CLIENT_ORIGIN: "" },
    stdio: "ignore"
  });
  await waitForServer(baseUrl);
});

after(async () => {
  for (const client of clients) client.disconnect();
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill();
    await Promise.race([once(serverProcess, "exit"), new Promise((resolve) => setTimeout(resolve, 2_000))]);
  }
});

test("health endpoint and empty workspace snapshot work", async () => {
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const response = await fetch(`${baseUrl}/api/workspaces/http-check`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { workspaceId: "http-check", revision: 0, tasks: [] });
});

test("workspace members receive live task creation updates", async () => {
  const first = await connectClient();
  const second = await connectClient();
  const firstState = await joinWorkspace(first, "live-board");
  const secondState = await joinWorkspace(second, "live-board");
  assert.equal(firstState.revision, 0);
  assert.equal(secondState.revision, 0);

  const firstUpdate = nextEvent<{ revision: number; tasks: Array<{ title: string; column: string }> }>(first, "workspace:changed");
  const secondUpdate = nextEvent<{ revision: number; tasks: Array<{ title: string; column: string }> }>(second, "workspace:changed");
  first.emit("task:create", { workspaceId: "live-board", title: "Write integration tests" });

  const [one, two] = await Promise.all([firstUpdate, secondUpdate]);
  assert.equal(one.revision, 1);
  assert.equal(two.revision, 1);
  assert.equal(one.tasks[0]?.title, "Write integration tests");
  assert.equal(one.tasks[0]?.column, "backlog");
});

test("tasks can be updated, moved, and deleted with the correct revision", async () => {
  const client = await connectClient();
  await joinWorkspace(client, "task-lifecycle");

  const createdPromise = nextEvent<{ revision: number; tasks: Array<{ id: string }> }>(client, "workspace:changed");
  client.emit("task:create", { workspaceId: "task-lifecycle", title: "Initial task" });
  const created = await createdPromise;
  const taskId = created.tasks[0]?.id;
  assert.ok(taskId);

  const updatedPromise = nextEvent<{ revision: number; tasks: Array<{ title: string }> }>(client, "workspace:changed");
  client.emit("task:update", { workspaceId: "task-lifecycle", taskId, title: "Updated task", expectedRevision: 1 });
  const updated = await updatedPromise;
  assert.equal(updated.revision, 2);
  assert.equal(updated.tasks[0]?.title, "Updated task");

  const movedPromise = nextEvent<{ revision: number; tasks: Array<{ column: string }> }>(client, "workspace:changed");
  client.emit("task:move", { workspaceId: "task-lifecycle", taskId, column: "in_progress", expectedRevision: 2 });
  const moved = await movedPromise;
  assert.equal(moved.revision, 3);
  assert.equal(moved.tasks[0]?.column, "in_progress");

  const deletedPromise = nextEvent<{ revision: number; tasks: unknown[] }>(client, "workspace:changed");
  client.emit("task:delete", { workspaceId: "task-lifecycle", taskId, expectedRevision: 3 });
  const deleted = await deletedPromise;
  assert.equal(deleted.revision, 4);
  assert.equal(deleted.tasks.length, 0);
});

test("stale revisions return a conflict and current workspace snapshot", async () => {
  const client = await connectClient();
  await joinWorkspace(client, "revision-conflict");

  const createdPromise = nextEvent<{ tasks: Array<{ id: string }> }>(client, "workspace:changed");
  client.emit("task:create", { workspaceId: "revision-conflict", title: "Versioned task" });
  const created = await createdPromise;
  const taskId = created.tasks[0]?.id;
  assert.ok(taskId);

  const conflictPromise = nextEvent<{ revision: number; tasks: Array<{ id: string }> }>(client, "operation:conflict");
  client.emit("task:move", { workspaceId: "revision-conflict", taskId, column: "done", expectedRevision: 0 });
  const conflict = await conflictPromise;
  assert.equal(conflict.revision, 1);
  assert.equal(conflict.tasks[0]?.id, taskId);
});

test("invalid task payloads are rejected with an operation error", async () => {
  const client = await connectClient();
  await joinWorkspace(client, "invalid-payload");

  const errorPromise = nextEvent<{ message: string }>(client, "operation:error");
  client.emit("task:create", { workspaceId: "invalid-payload", title: "x" });
  const error = await errorPromise;
  assert.match(error.message, /invalid/i);
});

test("updates do not cross workspace room boundaries", async () => {
  const first = await connectClient();
  const second = await connectClient();
  await joinWorkspace(first, "isolated-one");
  await joinWorkspace(second, "isolated-two");

  const firstUpdate = nextEvent<{ revision: number }>(first, "workspace:changed");
  const secondUpdate = nextEvent(second, "workspace:changed", 300).then(
    () => true,
    () => false
  );
  first.emit("task:create", { workspaceId: "isolated-one", title: "Private board task" });

  const update = await firstUpdate;
  assert.equal(update.revision, 1);
  assert.equal(await secondUpdate, false);
});
