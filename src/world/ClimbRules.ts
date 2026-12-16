export interface MantleStartConditions {
  /** True only when supported by the floor or a solid object, not merely near a ledge. */
  grounded: boolean;
  jumping: boolean;
  hasReachableLedge: boolean;
  hasClimbAnimation: boolean;
  alreadyMantling: boolean;
}

/**
 * A mantle is legal only while supported, with a reachable ledge and an animation that
 * can carry the character through the climb. Being near a ledge while airborne is never
 * sufficient and must not cancel the jump arc.
 */
export function canStartMantle(conditions: MantleStartConditions): boolean {
  return (
    conditions.grounded &&
    !conditions.jumping &&
    conditions.hasReachableLedge &&
    conditions.hasClimbAnimation &&
    !conditions.alreadyMantling
  );
}
