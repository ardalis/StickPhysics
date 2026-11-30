/**
 * Counts touching shape pairs, for the debug overlay (#11).
 *
 * Jolt reports every touching pair once per collision step, as `OnContactAdded` (new) or
 * `OnContactPersisted` (continuing). The count is the number of those reports in the most recent
 * substep, so it reads the contacts as of the end of the last {@link PhysicsWorld.step}. A pair
 * is one contact manifold (e.g. a box lying on the ground counts once, not per corner).
 *
 * Jolt allows a single contact listener per physics system. #13 (per-contact friction readout)
 * needs contact callbacks too: extend this listener into a shared one there rather than
 * replacing it with a second `SetContactListener` call.
 */
import type { PhysicsWorld } from './world';

export class ContactCounter {
  private current = 0;
  private attached = true;
  private readonly listener: InstanceType<PhysicsWorld['jolt']['ContactListenerJS']>;
  private readonly removeSubstepListener: () => void;

  constructor(private readonly world: PhysicsWorld) {
    const J = world.jolt;
    if (J.getPointer(world.system.GetContactListener()) !== 0) {
      throw new Error('ContactCounter: the world already has a contact listener.');
    }
    const listener = new J.ContactListenerJS();
    listener.OnContactValidate = () => J.ValidateResult_AcceptAllContactsForThisBodyPair;
    listener.OnContactAdded = () => {
      this.current++;
    };
    listener.OnContactPersisted = () => {
      this.current++;
    };
    listener.OnContactRemoved = () => {};
    this.listener = listener;
    world.system.SetContactListener(listener);
    this.removeSubstepListener = world.onBeforeSubstep(() => {
      this.current = 0;
    });
  }

  /** Touching shape pairs in the last substep. 0 before the first step. */
  get count(): number {
    return this.current;
  }

  /** Detaches from the world and frees the listener. Safe to call twice. */
  dispose(): void {
    if (!this.attached) return;
    this.attached = false;
    this.removeSubstepListener();
    if (!this.world.isDisposed) {
      // Detach before freeing, or Jolt would call into a destroyed listener.
      const J = this.world.jolt;
      this.world.system.SetContactListener(J.wrapPointer(0, J.ContactListener));
    }
    this.world.jolt.destroy(this.listener);
    this.current = 0;
  }
}
