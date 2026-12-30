/** Steps in which an order waits or is worked on, in order. */
export const WaitStages = Object.freeze(['assignment', 'start', 'preparation', 'handoff', 'delivery']);

/**
 * Starting limits in minutes, used until the Operation Manager saves their own (analytics_thresholds).
 * Reaching `warning` makes a step delayed, reaching `critical` makes it critical.
 */
export const DefaultThresholds = Object.freeze({
  assignment: { warning_minutes: 5, critical_minutes: 10 },
  start: { warning_minutes: 5, critical_minutes: 15 },
  preparation: { warning_minutes: 20, critical_minutes: 35 },
  handoff: { warning_minutes: 10, critical_minutes: 20 },
  delivery: { warning_minutes: 45, critical_minutes: 75 },
});

/** Lower bounds in minutes of the waiting-time ranges. The last one is open-ended. */
export const WaitBuckets = Object.freeze([0, 5, 10, 20, 30, 60]);

/** Fewer measurements than this are shown, but never ranked, compared or called a bottleneck. */
export const MIN_SAMPLE = 5;

/** An average this many times the median of the others is flagged as unusually slow. */
export const SLOW_FACTOR = 1.5;

/** A branch is overloaded with at least MIN_SAMPLE active orders and this many times the usual number. */
export const HIGH_WORKLOAD_FACTOR = 1.5;

/** Collected and dine-in orders end when preparation ends: nobody delivers them. */
export const NO_DELIVERY_TYPES = Object.freeze(['pickup', 'din_in']);
