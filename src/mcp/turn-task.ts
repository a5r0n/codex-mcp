/**
 * A wait for the end of a turn, answered as an MCP task.
 *
 * A held tool call occupies the agent that made it. A client that declared the
 * tasks extension is handed a task instead: its agent goes on working, and the
 * client delivers the answer when the turn ends or an action arrives.
 */
import type { CallToolResult, ServerContext } from "@modelcontextprotocol/server";
import {
  declaresTasksExtension,
  InMemoryTaskStore,
  TasksExtension,
} from "@modelcontextprotocol/server/ext/tasks";
import type { SessionManager } from "../session/manager/session-manager.js";
import { type CodexCheckParams, watchTurn } from "../tools/codex-check.js";
import { ProgressReporter } from "../utils/progress-notifier.js";
import { payloadIsError, runTool } from "./envelope.js";

/** How long a task watches one turn before it answers with the state it found. */
const TASK_WATCH_MS = 12 * 60 * 60 * 1000;
/** Twice the watch, so an answer stays readable for at least as long again. */
const TASK_TTL_MS = 2 * TASK_WATCH_MS;
/** How often the client is told to look; only a status line rides on it. */
const TASK_POLL_INTERVAL_MS = 2_000;

/** The tasks of one server process, whichever protocol instance asked for them. */
export class TurnTasks {
  private readonly store = new InMemoryTaskStore();
  readonly extension = new TasksExtension(this.store, {
    defaultTtlMs: TASK_TTL_MS,
    defaultPollIntervalMs: TASK_POLL_INTERVAL_MS,
  });

  constructor(private readonly sessionManager: SessionManager) {}

  /**
   * Whether this check is one to answer with a task: the client takes tasks, the
   * caller waits for the end of the turn, and the turn has not ended yet.
   */
  accepts(args: CodexCheckParams, ctx: ServerContext): boolean {
    if (args.action !== "poll" || args.until !== "turn_end" || args.waitMs === 0) return false;
    return declaresTasksExtension(ctx) && this.stillRuns(args.sessionId);
  }

  /** Start watching, and answer with the task that will carry the result. */
  async start(args: CodexCheckParams, ctx: ServerContext): Promise<CallToolResult> {
    const task = await this.extension.create(ctx);
    const handle = this.store.handle(task.taskId);
    const reporter = new ProgressReporter(task.taskId, (notification) =>
      handle.status(notification.params.message ?? "")
    );
    // Not awaited: the request ends with the task's id and the watch outlives it.
    void runTool(
      () =>
        watchTurn(
          args.sessionId,
          this.sessionManager,
          args.waitMs ?? TASK_WATCH_MS,
          handle.signal,
          reporter
        ),
      payloadIsError
    ).then((result) => handle.complete(result));
    return task;
  }

  /** Stop every watch. The turns themselves run on. */
  close(): void {
    this.store.close();
  }

  /** A session that cannot be read is left to the ordinary check, which reports why. */
  private stillRuns(sessionId: string): boolean {
    try {
      return !this.sessionManager.getSessionSignal(sessionId).awaitsCaller;
    } catch {
      return false;
    }
  }
}
