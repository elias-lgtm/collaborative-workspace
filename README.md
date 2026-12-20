# Real-Time Collaborative Workspace

[![Tests](https://github.com/elias-lgtm/collaborative-workspace/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/elias-lgtm/collaborative-workspace/actions/workflows/tests.yml)

A TypeScript/Node.js collaboration backend using Socket.IO. Multiple connected users can join a workspace and receive live Kanban-board updates.

## Core concepts

- WebSocket room isolation by workspace
- Runtime payload validation with Zod
- Revision-based optimistic concurrency checks
- Server-generated task IDs and timestamps
- Broadcast workspace snapshots after successful mutations
- Conflict responses include the current workspace snapshot

## Run locally

Requires Node.js 20 or newer.

```bash
npm ci
npm run dev
```

The development server listens on `http://localhost:4000`. Health check: `GET /health`.

## Socket events

Client to server:

| Event | Purpose |
|---|---|
| `workspace:join` | Join a workspace using `workspaceId` |
| `task:create` | Create a task with a title and optional assignee |
| `task:move` | Move a task to a column using its expected revision |
| `task:update` | Update a task title using its expected revision |
| `task:delete` | Delete a task using its expected revision |

Server to client:

- `workspace:state`
- `workspace:changed`
- `operation:error`
- `operation:conflict`

Available columns are `backlog`, `in_progress`, and `done`.

## Checks and tests

Run the project checks:

```bash
npm run typecheck
npm run build
npm test
```

The integration tests start the server and connect Socket.IO clients. They cover the health endpoint, live task updates, task creation/update/movement/deletion, stale-revision conflicts, invalid payloads, and workspace isolation. GitHub Actions runs the checks on pushes and pull requests to `main`.

## Scope and limitations

Workspace state is held in memory and resets when the server restarts. This project demonstrates real-time event flow and conflict detection, but it is not a multi-instance production service. A production deployment would need persistent storage, authentication, authorization, rate limiting, durable events, and a shared adapter such as Redis for horizontally scaled Socket.IO servers.

## Author

Elias Abdu — [GitHub](https://github.com/elias-lgtm)
