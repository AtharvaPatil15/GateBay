import { describe, expect, it } from 'vitest';
import { createJobs, describeError, didSomething } from './jobs';

const recorder = () => {
  const lines: string[] = [];
  return { lines, info: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
};
const gate = () => {
  let open = () => {};
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open: () => open() };
};

describe('what the worker logs', () => {
  it('only a run that did something', async () => {
    const log = recorder();
    const jobs = createJobs(log);
    await jobs.run('messages', async () => ({ sent: 0, failed: 0 }));
    await jobs.run('messages', async () => ({ sent: 2, failed: 0 }));
    expect(log.lines).toEqual(['worker: messages {"sent":2,"failed":0}']);
    expect(didSomething({ a: 0, b: [], c: null, d: '' })).toBe(false);
  });

  it('a failure with its name, code and message, and no values', async () => {
    const log = recorder();
    const e = Object.assign(
      new Error(
        'Raw query failed.\n Code: `23505`. Key (email)=(asha@example.com) at postgresql://w:pw@db:5432/gatebay for MH12AB1234, invalid uuid: "secret value"',
      ),
      { name: 'PrismaClientKnownRequestError', code: 'P2010' },
    );
    await createJobs(log).run('timeouts', () => Promise.reject(e));
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).toContain(
      'worker: timeouts failed: PrismaClientKnownRequestError P2010: Raw query failed. Code: `23505`',
    );
    expect(log.lines[0]).not.toMatch(/asha|pw@|5432|MH12AB1234|secret/);
    expect(describeError('text')).toBe('unknown error');
  });
});

describe('running and stopping', () => {
  it('never runs a job over itself, and other jobs go on', async () => {
    const jobs = createJobs(recorder());
    const g = gate();
    let slow = 0;
    let other = 0;
    const first = jobs.run('slow', async () => {
      slow++;
      await g.wait;
    });
    await jobs.run('slow', async () => slow++);
    await jobs.run('other', async () => other++);
    expect([slow, other]).toEqual([1, 1]);
    g.open();
    await first;
    await jobs.run('slow', async () => slow++);
    expect(slow).toBe(2);
  });

  it('waits for the running job, starts nothing new, and gives up at the limit', async () => {
    const jobs = createJobs(recorder());
    const g = gate();
    let done = false;
    void jobs.run('job', async () => {
      await g.wait;
      done = true;
    });
    setTimeout(g.open, 30);
    expect(await jobs.stop(2000)).toEqual([]);
    expect(done).toBe(true);
    let late = false;
    await jobs.run('late', async () => (late = true));
    expect(late).toBe(false);

    const stuck = createJobs(recorder());
    void stuck.run('stuck', () => new Promise(() => {}));
    expect(await stuck.stop(20)).toEqual(['stuck']);
  });
});
