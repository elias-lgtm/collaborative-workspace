# Real-Time Collaborative Workspace

A TypeScript/Node.js collaboration backend using Socket.IO. Multiple connected users can join a workspace and receive live Kanban-board updates.

## Advanced concepts
- WebSocket room isolation per workspace
- Runtime payload validation with Zod
- Revision-based optimistic concurrency checks
- Server-generated task IDs and timestamps
- Broadcast snapshots after successful mutations
- Conflict messages return the current workspace snapshot

## Run
Requires Node.js 20+.

```bash
npm install
npm run dev
```
Server: http://localhost:4000. Health: `GET /health`.

## Socket events
Client to server:
- `workspace:join` — `{ workspaceId }`
- `task:create` — `{ workspaceId, title, assignee? }`
- `task:move` — `{ workspaceId, taskId, column, expectedRevision }`
- `task:update` — `{ workspaceId, taskId, title, expectedRevision }`
- `task:delete` — `{ workspaceId, taskId, expectedRevision }`

Server to client:
- `workspace:state`
- `workspace:changed`
- `operation:error`
- `operation:conflict`

Columns are `backlog`, `in_progress`, and `done`.

## Scope and limitations
Workspace state is held in memory and resets when the server restarts. This project demonstrates real-time event flow and conflict detection, but it is not yet a multi-instance production service. Production deployment should add persistent storage, authentication, authorization, rate limiting, durable events, and a shared adapter such as Redis for horizontally scaled Socket.IO servers.

## Author
Elias Abdu — https://github.com/elias-lgtm
