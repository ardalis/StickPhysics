/**
 * The 4-stick bomb's raised friction (#120), apart from `weave.ts` so the settled-state key
 * (`settled-states.ts`) can use it without loading Jolt. Headless; μ is unitless.
 */
import { STICK_LIMITS, type StickDefinition } from './stick-definition';

/**
 * How much harder the 4-stick bomb's sticks grip than the stick they are made from (#120): its
 * sticks' μs and μk are the stick's times this, up to `STICK_LIMITS`. At the standard stick's
 * μ 0.4 no 4-stick layout holds in this model, while the real bomb in the photo does. The model
 * leaves out what likely holds it: tips resting on their neighbours and the sticks' width resisting
 * tilt (#163). The raised friction stands in for those on this bomb only; the default stick keeps
 * wood's value (#164 weighs raising that).
 */
export const FOUR_STICK_FRICTION_FACTOR = 2;

/** The 4-stick bomb's sticks for `definition`: its friction raised (`FOUR_STICK_FRICTION_FACTOR`). */
export function fourStickDefinition(definition: StickDefinition): StickDefinition {
  const staticFriction = Math.min(
    STICK_LIMITS.staticFriction.max,
    definition.staticFriction * FOUR_STICK_FRICTION_FACTOR,
  );
  return {
    ...definition,
    staticFriction,
    kineticFriction: Math.min(
      staticFriction,
      definition.kineticFriction * FOUR_STICK_FRICTION_FACTOR,
    ),
  };
}
