export type KmsgProbeResult = {
  ok: boolean;
  cliPath: string;
  stdout?: string;
  stderr?: string;
  error?: string;
};

export async function probeKmsg(params: {
  cliPath: string;
  timeoutMs: number;
  runCommandWithTimeout: (
    argv: string[],
    options: { timeoutMs: number },
  ) => Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>;
}): Promise<KmsgProbeResult> {
  const result = await params.runCommandWithTimeout([params.cliPath, "status"], {
    timeoutMs: params.timeoutMs,
  });

  if (result.code !== 0) {
    return {
      ok: false,
      cliPath: params.cliPath,
      stdout: result.stdout,
      stderr: result.stderr,
      error:
        result.stderr.trim() || result.stdout.trim() || `kmsg status failed (exit ${result.code})`,
    };
  }

  return {
    ok: true,
    cliPath: params.cliPath,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}
