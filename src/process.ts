import { spawn } from "node:child_process";

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type Run = (
  command: string,
  args: readonly string[],
) => Promise<RunResult>;

export const runProcess: Run = (command, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (cause) => {
      reject(new Error(`Failed to run ${command}: ${cause.message}`, { cause }));
    });
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });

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
