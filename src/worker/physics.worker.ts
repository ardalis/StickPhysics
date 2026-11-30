/**
 * The physics worker's entry (ADR 006, #106): loads Jolt, then runs a {@link SimHost} on its own
 * clock and answers the main thread's command batches. Created by `app/sim-client.ts` with
 * `new Worker(new URL('../worker/physics.worker.ts', import.meta.url), { type: 'module' })`.
 *
 * The `?url` import makes Vite copy the `.wasm` into `dist/assets/` with a hashed name and return
 * its URL under the `/StickPhysics/` base, which Emscripten's `locateFile` fetches.
 */
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import { loadJolt } from '../sim/jolt';
import { transferablesOf, type ClientMessage, type HostMessage } from './protocol';
import { SimHost } from './sim-host';

/** The parts of `DedicatedWorkerGlobalScope` used here (the app's tsconfig has DOM types only). */
interface WorkerScope {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<ClientMessage>) => void) | null;
}
const scope = self as unknown as WorkerScope;

/** A tick every display frame or so while the scene keeps up; back to back when it does not. */
const TICK_MS = 1000 / 60;

const now = () => performance.now() / 1000;
const host = new SimHost({ now });
let visible = true;
let ready = false;
let last = now();
/** Whether a tick is due (by timer or at once); none while hidden or after a failure. */
let scheduled = false;
/** Batches that arrived while Jolt was still loading. */
const queued: ClientMessage[] = [];

const post = (message: HostMessage | undefined) => {
  if (message) scope.postMessage(message, transferablesOf(message));
};

// A zero-delay timer is clamped, and on a busy machine it can wake hundreds of milliseconds late
// (measured: 4–6 ticks/s with every core busy, 0.02× sim speed instead of 0.2×). A message to
// itself runs as soon as the thread is free.
const channel = new MessageChannel();
channel.port1.onmessage = () => tick();
const schedule = (delayMs: number) => {
  scheduled = true;
  if (delayMs > 1) setTimeout(tick, delayMs);
  else channel.port2.postMessage(undefined);
};

function tick(): void {
  scheduled = false;
  if (!visible || host.hasFailed) {
    post(host.takeMessage());
    return;
  }
  const start = now();
  host.tick(start - last);
  last = start;
  post(host.takeMessage());
  // Light scenes wait for the next display frame or so; a scene that cannot keep up goes on.
  schedule(TICK_MS - (now() - start) * 1000);
}

const handle = (message: ClientMessage) => {
  if (message.kind === 'visible') {
    visible = message.visible;
    if (visible && !scheduled) {
      // Hidden time is not owed (as when requestAnimationFrame stopped the old loop).
      last = now();
      schedule(0);
    }
    return;
  }
  host.apply(message);
  post(host.takeMessage());
  // Test only (#126): an error thrown outside the host, as a crash in the worker itself would be.
  if (message.commands.some((c) => c.type === 'testFail' && c.mode === 'worker')) {
    setTimeout(() => {
      throw new Error('StickPhysics test failure: the worker threw (forced by the test hook)');
    });
  }
};

scope.onmessage = (event) => {
  if (ready) handle(event.data);
  else queued.push(event.data);
};

loadJolt({ wasmUrl: joltWasmUrl }).then(
  () => {
    ready = true;
    post({ kind: 'ready' });
    for (const message of queued.splice(0)) handle(message);
    last = now();
    schedule(0);
  },
  (error: unknown) => {
    post({ kind: 'fatal', message: error instanceof Error ? error.message : String(error) });
  },
);
