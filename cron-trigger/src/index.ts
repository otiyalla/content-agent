import { run, type Env } from './worker';

// The Worker's entry module. It exports only the handler: the Workers runtime treats every export of this
// file as an entrypoint, and current versions refuse to start when one is a plain value (CRONS, WATCH_HOUR).
// The logic, the schedule and everything the tests use live in ./worker.ts.

export default {
  async scheduled(event: { cron: string; scheduledTime: number }, env: Env): Promise<void> {
    await run(event, env);
  },
  // No public endpoint: nothing can be triggered over HTTP.
  async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  },
};
