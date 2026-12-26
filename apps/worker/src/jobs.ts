/** Running jobs one at a time by name, and saying what happened without putting anybody's data in the log. */

export interface JobLog {
  info(line: string): void;
  error(line: string): void;
}

/** False for a result that is empty, zero or false all the way down: that run changed nothing. */
export function didSomething(out: unknown): boolean {
  if (typeof out === 'object' && out !== null) return Object.values(out).some(didSomething);
  return Boolean(out);
}

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

/**
 * The name, the code and the message of an error, on one line. A database error can quote the row it refused and a
 * connection error can quote the address with its password, so everything that may be a value is cut out.
 */
export function describeError(e: unknown): string {
  if (!(e instanceof Error)) return 'unknown error';
  const { code, meta } = e as { code?: unknown; meta?: { code?: unknown } };
  const codes = [text(code), text(meta?.code)].filter(Boolean).join('/');
  const message = e.message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/(failing row contains|detail:)[\s\S]*/i, '$1 [removed]')
    .replace(/=\s*\([^)]*\)/g, '=([value])')
    .replace(/:\s*"[^"]*"/g, ': [value]')
    .replace(/'[^']*'/g, '[value]')
    .replace(/[^\s@"'`(<]+@[^\s"'`)>]+/g, '[email]')
    // plates, phone numbers, codes and tokens: anything of six or more characters with a digit in it
    .replace(/\+?\b(?=[\w-]*\d)[\w-]{6,}\b/g, '[value]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  return `${e.name}${codes ? ` ${codes}` : ''}: ${message}`;
}

export function createJobs(log: JobLog) {
  const running = new Map<string, Promise<void>>();
  let stopping = false;

  async function attempt(name: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      const out = await fn();
      if (didSomething(out)) log.info(`worker: ${name} ${JSON.stringify(out)}`);
    } catch (e) {
      log.error(`worker: ${name} failed: ${describeError(e)}`);
    }
  }

  return {
    /** Runs a job. Does nothing while the same job is still running, or once the worker is stopping. */
    async run(name: string, fn: () => Promise<unknown>): Promise<void> {
      if (stopping || running.has(name)) return;
      const job = attempt(name, fn);
      running.set(name, job);
      await job;
      running.delete(name);
    },
    /** Starts nothing new and waits for what is running, at most `ms`. Resolves to the jobs that did not finish. */
    async stop(ms: number): Promise<string[]> {
      stopping = true;
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      });
      await Promise.race([Promise.all(running.values()), limit]);
      clearTimeout(timer);
      return [...running.keys()];
    },
  };
}
