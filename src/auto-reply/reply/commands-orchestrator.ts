import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { CommandHandler } from "./commands-types.js";
import { logVerbose } from "../../globals.js";

const SUMMARY_COMMAND = "/summary-now";
const AUDIT_COMMAND = "/audit";
const PATCH_COMMAND = "/patch!";
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const MAX_OUTPUT_CHARS = 20_000;

type ProcessRunResult = {
  ok: boolean;
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  errorMessage?: string;
};

type RepoSnapshot = {
  repoPath: string;
  repoName: string;
  isGit: boolean;
  branch?: string;
  commit?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  changedFiles: string[];
  dirtyCount: number;
  note?: string;
};

function appendBounded(current: string, chunk: string, maxChars: number): string {
  if (chunk.length === 0 || current.length >= maxChars) {
    return current;
  }
  const available = maxChars - current.length;
  if (available <= 0) {
    return current;
  }
  return current + chunk.slice(0, available);
}

async function runProcess(params: {
  command: string;
  args: string[];
  cwd?: string;
  timeoutMs?: number;
  maxOutputChars?: number;
}): Promise<ProcessRunResult> {
  const startedAt = Date.now();
  const timeoutMs = Math.max(1_000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxOutputChars = Math.max(2_000, params.maxOutputChars ?? MAX_OUTPUT_CHARS);
  return await new Promise((resolve) => {
    const child = spawn(params.command, params.args, {
      cwd: params.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    let done = false;
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: Omit<ProcessRunResult, "durationMs">) => {
      if (done) {
        return;
      }
      done = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      if (killTimer) {
        clearTimeout(killTimer);
      }
      resolve({
        ...result,
        durationMs: Date.now() - startedAt,
      });
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stdout = appendBounded(stdout, text, maxOutputChars);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderr = appendBounded(stderr, text, maxOutputChars);
    });

    child.on("error", (error) => {
      finish({
        ok: false,
        code: null,
        signal: null,
        stdout,
        stderr,
        timedOut: false,
        errorMessage: error.message,
      });
    });
    child.on("close", (code, signal) => {
      finish({
        ok: code === 0 && !timedOut,
        code,
        signal,
        stdout,
        stderr,
        timedOut,
      });
    });

    timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, 2_000);
    }, timeoutMs);
  });
}

function parseCommandArgs(commandBody: string, alias: string): string {
  if (commandBody === alias) {
    return "";
  }
  if (commandBody.startsWith(`${alias} `)) {
    return commandBody.slice(alias.length + 1).trim();
  }
  return "";
}

function resolveTaskTimeoutMs(): number {
  const raw = process.env.OPENCLAW_ORCHESTRATOR_TIMEOUT_MS?.trim();
  if (!raw) {
    return DEFAULT_TIMEOUT_MS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  return parsed;
}

function resolveTaskCwd(workspaceDir: string): string {
  const override = process.env.OPENCLAW_ORCHESTRATOR_CWD?.trim();
  if (override) {
    const resolved = path.resolve(override);
    if (fs.existsSync(resolved)) {
      return resolved;
    }
  }
  if (workspaceDir.trim() && fs.existsSync(workspaceDir)) {
    return workspaceDir;
  }
  return process.cwd();
}

function resolveRepoDirs(workspaceDir: string): string[] {
  const configured = process.env.OPENCLAW_ORCHESTRATOR_REPOS?.trim() ?? "";
  const roots = configured
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(resolveTaskCwd(workspaceDir), entry));
  if (roots.length === 0) {
    roots.push(resolveTaskCwd(workspaceDir));
  }
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const root of roots) {
    if (!root || seen.has(root)) {
      continue;
    }
    seen.add(root);
    deduped.push(root);
  }
  return deduped;
}

function formatOutputBlock(result: ProcessRunResult): string {
  const parts: string[] = [];
  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  if (stdout) {
    parts.push(stdout);
  }
  if (stderr) {
    parts.push(stderr);
  }
  const combined = parts.join("\n");
  if (!combined) {
    return "(출력 없음)";
  }
  return `\`\`\`txt\n${combined}\n\`\`\``;
}

function parseChangedFiles(statusRaw: string): string[] {
  const lines = statusRaw
    .split(/\r?\n/g)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  return lines
    .map((line) => {
      const match = line.match(/^..[\s]+(.+)$/);
      const body = (match?.[1] ?? line).trim();
      const unquoted = body.replace(/^"(.*)"$/, "$1");
      const renamed = unquoted.split(" -> ").at(-1) ?? unquoted;
      return renamed.trim();
    })
    .filter(Boolean);
}

async function runGit(repoPath: string, args: string[]): Promise<string | null> {
  const result = await runProcess({
    command: "git",
    args,
    cwd: repoPath,
    timeoutMs: 10_000,
    maxOutputChars: 4_000,
  });
  if (!result.ok) {
    return null;
  }
  const out = result.stdout.trim();
  return out.length > 0 ? out : null;
}

async function collectRepoSnapshot(repoPath: string): Promise<RepoSnapshot> {
  const repoName = path.basename(repoPath) || repoPath;
  if (!fs.existsSync(repoPath)) {
    return {
      repoPath,
      repoName,
      isGit: false,
      changedFiles: [],
      dirtyCount: 0,
      note: "경로 없음",
    };
  }

  const isGitRaw = await runGit(repoPath, ["rev-parse", "--is-inside-work-tree"]);
  if (isGitRaw !== "true") {
    return {
      repoPath,
      repoName,
      isGit: false,
      changedFiles: [],
      dirtyCount: 0,
      note: "git 리포 아님",
    };
  }

  const branch = await runGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const commit = await runGit(repoPath, ["rev-parse", "--short", "HEAD"]);
  const upstream = await runGit(repoPath, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{upstream}",
  ]);
  const statusRaw = (await runGit(repoPath, ["status", "--porcelain"])) ?? "";
  const changedFiles = parseChangedFiles(statusRaw);
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const counts = await runGit(repoPath, [
      "rev-list",
      "--left-right",
      "--count",
      `${upstream}...HEAD`,
    ]);
    if (counts) {
      const [behindRaw, aheadRaw] = counts.trim().split(/\s+/);
      behind = Number.parseInt(behindRaw ?? "0", 10);
      ahead = Number.parseInt(aheadRaw ?? "0", 10);
      if (!Number.isFinite(behind)) {
        behind = 0;
      }
      if (!Number.isFinite(ahead)) {
        ahead = 0;
      }
    }
  }

  return {
    repoPath,
    repoName,
    isGit: true,
    branch: branch ?? undefined,
    commit: commit ?? undefined,
    upstream: upstream ?? undefined,
    ahead,
    behind,
    changedFiles,
    dirtyCount: changedFiles.length,
  };
}

async function collectRepoSnapshots(workspaceDir: string): Promise<RepoSnapshot[]> {
  const repoDirs = resolveRepoDirs(workspaceDir);
  const snapshots: RepoSnapshot[] = [];
  for (const repoDir of repoDirs) {
    snapshots.push(await collectRepoSnapshot(repoDir));
  }
  return snapshots;
}

function buildNextActions(snapshots: RepoSnapshot[]): string[] {
  const actions: string[] = [];
  for (const snapshot of snapshots) {
    if (!snapshot.isGit) {
      continue;
    }
    if (snapshot.dirtyCount > 0) {
      actions.push(`${snapshot.repoName}: 변경사항 검토 후 커밋`);
    }
    if ((snapshot.ahead ?? 0) > 0) {
      actions.push(`${snapshot.repoName}: 원격으로 푸시`);
    }
    if ((snapshot.behind ?? 0) > 0) {
      actions.push(`${snapshot.repoName}: 원격 변경 pull --rebase`);
    }
  }
  actions.push("/audit <task> 로 점검 실행");
  actions.push("/patch! <task> 로 수정 실행");
  actions.push("/summary-now 로 최신 상태 재확인");
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const action of actions) {
    if (!action || seen.has(action)) {
      continue;
    }
    seen.add(action);
    deduped.push(action);
    if (deduped.length >= 3) {
      break;
    }
  }
  return deduped;
}

function buildSummaryReply(snapshots: RepoSnapshot[]): string {
  const gitSnapshots = snapshots.filter((snapshot) => snapshot.isGit);
  const dirtyTotal = gitSnapshots.reduce((sum, snapshot) => sum + snapshot.dirtyCount, 0);
  const aheadTotal = gitSnapshots.reduce((sum, snapshot) => sum + (snapshot.ahead ?? 0), 0);
  const behindTotal = gitSnapshots.reduce((sum, snapshot) => sum + (snapshot.behind ?? 0), 0);

  const changedLines = gitSnapshots.flatMap((snapshot) =>
    snapshot.changedFiles.slice(0, 10).map((file) => `- ${snapshot.repoName}: ${file}`),
  );
  const verificationLines =
    snapshots.length === 0
      ? ["- 점검 대상 없음"]
      : snapshots.map((snapshot) => {
          if (!snapshot.isGit) {
            return `- ${snapshot.repoName}: ${snapshot.note ?? "git 점검 불가"}`;
          }
          const upstream = snapshot.upstream ? `upstream=${snapshot.upstream}` : "upstream=없음";
          return `- ${snapshot.repoName}: ${snapshot.branch ?? "?"}@${snapshot.commit ?? "?"}, dirty=${snapshot.dirtyCount}, ahead=${snapshot.ahead ?? 0}, behind=${snapshot.behind ?? 0}, ${upstream}`;
        });

  const tldr = [
    `점검 리포 ${snapshots.length}개, git 리포 ${gitSnapshots.length}개`,
    `워킹트리 변경 파일 ${dirtyTotal}개`,
    `푸시 상태 ahead ${aheadTotal}, behind ${behindTotal}`,
    gitSnapshots.length > 0
      ? `최근 커밋: ${gitSnapshots.map((snapshot) => `${snapshot.repoName}:${snapshot.commit ?? "?"}`).join(", ")}`
      : "git 리포를 찾지 못함",
    "명령 준비: /audit, /patch! 사용 가능",
  ];

  const nextActions = buildNextActions(snapshots);

  return [
    "TL;DR",
    `1. ${tldr[0]}`,
    `2. ${tldr[1]}`,
    `3. ${tldr[2]}`,
    `4. ${tldr[3]}`,
    `5. ${tldr[4]}`,
    "",
    "변경 파일",
    ...(changedLines.length > 0 ? changedLines : ["- 변경 파일 없음"]),
    "",
    "검증 결과",
    ...verificationLines,
    "",
    "다음 액션",
    `1. ${nextActions[0] ?? "/audit <task> 로 점검 실행"}`,
    `2. ${nextActions[1] ?? "/patch! <task> 로 수정 실행"}`,
    `3. ${nextActions[2] ?? "/summary-now 로 최신 상태 재확인"}`,
  ].join("\n");
}

function serializeSnapshotForDiff(snapshot: RepoSnapshot): string {
  return [
    snapshot.isGit ? "git" : "nogit",
    snapshot.commit ?? "",
    String(snapshot.dirtyCount),
    snapshot.changedFiles.join("|"),
  ].join("::");
}

function detectRepoMutations(before: RepoSnapshot[], after: RepoSnapshot[]): string[] {
  const beforeMap = new Map(
    before.map((snapshot) => [snapshot.repoPath, serializeSnapshotForDiff(snapshot)]),
  );
  const changed: string[] = [];
  for (const snapshot of after) {
    const previous = beforeMap.get(snapshot.repoPath);
    if (!previous) {
      continue;
    }
    if (previous !== serializeSnapshotForDiff(snapshot)) {
      changed.push(snapshot.repoName);
    }
  }
  return changed;
}

async function runTeamMode(params: {
  mode: "audit" | "patch";
  task: string;
  workspaceDir: string;
}): Promise<string> {
  const cwd = resolveTaskCwd(params.workspaceDir);
  const timeoutMs = resolveTaskTimeoutMs();
  const pythonBin = process.env.OPENCLAW_ORCHESTRATOR_PYTHON?.trim() || "python";
  const args = ["-m", "ops.agents.run_team", "--mode", params.mode, "--task", params.task];

  const before = await collectRepoSnapshots(params.workspaceDir);
  const result = await runProcess({
    command: pythonBin,
    args,
    cwd,
    timeoutMs,
    maxOutputChars: MAX_OUTPUT_CHARS,
  });
  const after = await collectRepoSnapshots(params.workspaceDir);
  const mutatedRepos = detectRepoMutations(before, after);
  const commandLabel = `${pythonBin} ${args.map((part) => (part.includes(" ") ? JSON.stringify(part) : part)).join(" ")}`;
  const modeLabel = params.mode === "audit" ? "audit" : "patch!";

  const lines = [
    `${params.mode === "audit" ? "🧪" : "🛠"} ${modeLabel} 실행 결과`,
    `- 명령: ${commandLabel}`,
    `- cwd: ${cwd}`,
    `- 종료: ${result.code ?? "?"}${result.timedOut ? " (timeout)" : ""}, ${Math.max(0, Math.round(result.durationMs / 100) / 10)}s`,
  ];
  if (params.mode !== "patch") {
    if (mutatedRepos.length > 0) {
      lines.push(`- 코드 변경 감지: 있음 (${mutatedRepos.join(", ")})`);
    } else {
      lines.push("- 코드 변경 감지: 없음");
    }
  }
  if (result.errorMessage) {
    lines.push(`- 실행 오류: ${result.errorMessage}`);
  }
  lines.push("");
  lines.push("출력");
  lines.push(formatOutputBlock(result));
  return lines.join("\n");
}

export const handleOrchestratorCommands: CommandHandler = async (params, allowTextCommands) => {
  if (!allowTextCommands) {
    return null;
  }
  const normalized = params.command.commandBodyNormalized;

  if (normalized === SUMMARY_COMMAND) {
    if (!params.command.isAuthorizedSender) {
      logVerbose(
        `Ignoring ${SUMMARY_COMMAND} from unauthorized sender: ${params.command.senderId || "<unknown>"}`,
      );
      return { shouldContinue: false };
    }
    const snapshots = await collectRepoSnapshots(params.workspaceDir);
    return {
      shouldContinue: false,
      reply: { text: buildSummaryReply(snapshots) },
    };
  }

  const isAudit = normalized === AUDIT_COMMAND || normalized.startsWith(`${AUDIT_COMMAND} `);
  const isPatch = normalized === PATCH_COMMAND || normalized.startsWith(`${PATCH_COMMAND} `);
  if (!isAudit && !isPatch) {
    return null;
  }
  if (!params.command.isAuthorizedSender) {
    logVerbose(
      `Ignoring ${isPatch ? PATCH_COMMAND : AUDIT_COMMAND} from unauthorized sender: ${params.command.senderId || "<unknown>"}`,
    );
    return { shouldContinue: false };
  }

  const task = parseCommandArgs(normalized, isPatch ? PATCH_COMMAND : AUDIT_COMMAND);
  if (!task) {
    return {
      shouldContinue: false,
      reply: {
        text: isPatch ? "사용법: /patch! <task>" : "사용법: /audit <task>",
      },
    };
  }

  try {
    const text = await runTeamMode({
      mode: isPatch ? "patch" : "audit",
      task,
      workspaceDir: params.workspaceDir,
    });
    return {
      shouldContinue: false,
      reply: { text },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      shouldContinue: false,
      reply: { text: `❌ 실행 실패: ${message}` },
    };
  }
};
