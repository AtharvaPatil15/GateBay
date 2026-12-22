import pg from 'pg';

/** The pause switch, flipped with the migration role (never the web role). Used by `npm run demo:pause`. */
export async function demoPauseCommand(
  url: string,
  action: 'on' | 'off' | 'status',
): Promise<string> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    if (action === 'status') {
      const r = await client.query('SELECT paused FROM demo_control');
      return `demo is ${r.rows[0]?.paused ? 'PAUSED' : 'running'}`;
    }
    await client.query('SELECT demo_set_paused($1)', [action === 'on']);
    return action === 'on' ? 'demo paused: no new sandboxes' : 'demo running';
  } finally {
    await client.end();
  }
}
