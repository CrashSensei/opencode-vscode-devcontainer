import { spawn } from "node:child_process";

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type Run = (
  command: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<RunResult>;

const defaultTimeoutMs = 30_000;

export const runProcess: Run = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      reject(new RangeError("Process timeout must be a non-negative number"));
      return;
    }
    if (options.signal?.aborted) {
      reject(processError("ProcessAbortError", `${command} was aborted`));
      return;
    }

    const child = spawn(command, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const cleanup = () => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
    };
    const settle = (action: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      action();
    };
    const terminate = (error: Error) => {
      child.kill("SIGKILL");
      settle(() => reject(error));
    };
    const abort = () => {
      terminate(processError("ProcessAbortError", `${command} was aborted`));
    };
    const timeout = setTimeout(() => {
      terminate(
        processError(
          "ProcessTimeoutError",
          `${command} timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);
    timeout.unref();
    options.signal?.addEventListener("abort", abort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (cause) => {
      settle(() =>
        reject(new Error(`Failed to run ${command}: ${cause.message}`, { cause })),
      );
    });
    child.once("close", (code) => {
      settle(() => resolve({ code, stdout, stderr }));
    });
  });

function processError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

export function assertSuccess(
  result: RunResult,
  description: string,
): RunResult {
  if (result.code === 0) {
    return result;
  }

  const detail = result.stderr.trim() || result.stdout.trim();
  const suffix = detail ? `: ${detail}` : "";
  throw new Error(
    `${description} failed with exit code ${result.code ?? "unknown"}${suffix}`,
  );
}
