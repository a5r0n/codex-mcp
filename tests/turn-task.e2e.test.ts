/**
 * The wait for the end of a turn as an MCP task, measured on the built server
 * over stdio with a client of revision 2026-07-28.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { HARNESS_RUNS_HERE, ServerProcess } from "./helpers/server-harness.js";

interface TaskState {
  resultType: string;
  taskId: string;
  status: string;
  statusMessage?: string;
  result?: ToolAnswer;
}

interface ToolAnswer {
  resultType?: string;
  taskId?: string;
  structuredContent?: Record<string, unknown>;
}

const servers: ServerProcess[] = [];

function startServer(): ServerProcess {
  const server = new ServerProcess();
  servers.push(server);
  return server;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.dispose()));
});

const call = <T>(server: ServerProcess, name: string, args: Record<string, unknown>): Promise<T> =>
  server.modernRequest<T>("tools/call", { name, arguments: args });

async function startTurn(server: ServerProcess, prompt: string): Promise<string> {
  const started = await call<ToolAnswer>(server, "codex", {
    prompt,
    cwd: process.cwd(),
    approvalPolicy: "never",
    sandbox: "read-only",
  });
  return String(started.structuredContent?.sessionId);
}

const waitForTurn = (server: ServerProcess, sessionId: string): Promise<TaskState> =>
  call<TaskState>(server, "codex_check", { action: "poll", sessionId, until: "turn_end" });

async function taskUntil(
  server: ServerProcess,
  taskId: string,
  reached: (task: TaskState) => boolean
): Promise<TaskState> {
  for (let round = 0; round < 100; round++) {
    const task = await server.modernRequest<TaskState>("tasks/get", { taskId });
    if (reached(task)) return task;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`task ${taskId} never got there`);
}

describe.skipIf(!HARNESS_RUNS_HERE)("waiting for a turn as a task", () => {
  it("answers at once, reports the activity, and completes with the turn", async () => {
    const server = startServer();
    const sessionId = await startTurn(server, "ACTIVITY=Counting-the-files HANG");

    const task = await waitForTurn(server, sessionId);
    expect(task.resultType).toBe("task");
    expect(task.status).toBe("working");

    const working = await taskUntil(server, task.taskId, (t) =>
      Boolean(t.statusMessage?.startsWith("Counting-the-files"))
    );
    expect(working.status).toBe("working");

    await call(server, "codex_session", { action: "interrupt", sessionId });
    const done = await taskUntil(server, task.taskId, (t) => t.status !== "working");
    expect(done.status).toBe("completed");
    expect(done.result?.structuredContent).toMatchObject({ sessionId, status: "idle" });
  }, 40_000);

  it("leaves the turn running when the task is cancelled", async () => {
    const server = startServer();
    const sessionId = await startTurn(server, "HANG");
    const task = await waitForTurn(server, sessionId);

    await server.modernRequest("tasks/cancel", { taskId: task.taskId });

    const after = await server.modernRequest<TaskState>("tasks/get", { taskId: task.taskId });
    expect(after.status).toBe("cancelled");
    const session = await call<ToolAnswer>(server, "codex_check", { action: "poll", sessionId });
    expect(session.structuredContent?.status).toBe("running");
  }, 40_000);

  it("answers directly when the turn has already ended or the session is unknown", async () => {
    const server = startServer();
    const sessionId = await startTurn(server, "Say hello");
    const first = await waitForTurn(server, sessionId);
    if (first.resultType === "task") {
      await taskUntil(server, first.taskId, (t) => t.status === "completed");
    }

    const again = (await waitForTurn(server, sessionId)) as ToolAnswer;
    expect(again.resultType).not.toBe("task");
    expect(again.structuredContent).toMatchObject({ sessionId, status: "idle" });

    const unknown = (await waitForTurn(server, "sess_none")) as ToolAnswer;
    expect(unknown.resultType).not.toBe("task");
    expect(String(unknown.structuredContent?.error)).toContain("SESSION_NOT_FOUND");
  }, 40_000);

  it("holds the call for a client that takes no tasks", async () => {
    const server = startServer();
    const sessionId = await startTurn(server, "HANG");

    const answer = await server.modernRequest<ToolAnswer>(
      "tools/call",
      {
        name: "codex_check",
        arguments: { action: "poll", sessionId, until: "turn_end", waitMs: 300 },
      },
      {}
    );

    expect(answer.resultType).not.toBe("task");
    expect(answer.structuredContent?.status).toBe("running");
    expect(answer.structuredContent?.waitedMs).toBeGreaterThanOrEqual(300);
  }, 40_000);
});

describe.skipIf(!HARNESS_RUNS_HERE)("the two protocol eras on one process", () => {
  it("serves a client that probes for the new revision and falls back", async () => {
    const server = startServer();
    await server.modernRequest("server/discover");
    await server.initialize();

    const started = await server.callTool("codex", {
      prompt: "HANG",
      cwd: process.cwd(),
      approvalPolicy: "never",
      sandbox: "read-only",
    });

    expect(started.status).toBe("running");
  }, 40_000);

  it("lists the skill that says how to drive Codex", async () => {
    const server = startServer();

    const listed = await server.modernRequest<{ skills: Array<{ uri: string }> }>("skills/list");

    expect(listed.skills.map((skill) => skill.uri)).toEqual(["skill://driving-codex/SKILL.md"]);
  }, 40_000);
});
