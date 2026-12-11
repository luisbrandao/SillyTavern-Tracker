import { log } from "../lib/utils.js";

// Stop-button support for the tracker's own requests.
//
// Core's stop button (stopGeneration() in script.js) only knows about core's abort controller and the
// streaming processor. While the tracker agent runs inside GENERATION_AFTER_COMMANDS neither covers
// what is in flight: the tracker request has its own connection, and the main request does not exist
// yet (with streaming it later gets a brand-new controller, so it went out anyway). Core does emit
// GENERATION_STOPPED on every click, so this module turns that into:
//   1. aborting every tracker request in flight and refusing new ones for the rest of the phase;
//   2. a pending stop that the generate interceptor (index.js) consumes to cancel the main generation.

/** Controllers of the tracker generations in flight. */
const activeControllers = new Set();
/** Nesting depth of "the extension is doing tracker work" (the render handler runs inside GENERATION_AFTER_COMMANDS). */
let phaseDepth = 0;
/** The user pressed stop during a tracker phase. */
let stopRequested = false;

/** Forgets a stop left over from an earlier generation. Call at the start of every real generation. */
export function resetStopRequest() {
	stopRequested = false;
}

/** Marks the start of tracker work that the stop button should be able to cancel. */
export function beginTrackerPhase() {
	phaseDepth++;
}

/** Marks the end of tracker work started with beginTrackerPhase(). */
export function endTrackerPhase() {
	phaseDepth = Math.max(0, phaseDepth - 1);
}

/**
 * Whether stop was pressed during the current tracker phase: nothing else should be requested.
 * @returns {boolean}
 */
export function isStopRequested() {
	return stopRequested;
}

/**
 * Returns true once if stop was pressed during the tracker phase, so the caller cancels the main generation.
 * @returns {boolean}
 */
export function consumeStopRequest() {
	const requested = stopRequested;
	stopRequested = false;
	return requested;
}

/**
 * Creates the abort controller for one tracker generation. It is born aborted when stop was already
 * pressed in this phase, so a second queued request (stale base, two-stage) never starts.
 * @returns {AbortController}
 */
export function createTrackerAbortController() {
	const controller = new AbortController();
	if (stopRequested && phaseDepth > 0) controller.abort();
	else activeControllers.add(controller);
	return controller;
}

/**
 * Unregisters a controller created with createTrackerAbortController().
 * @param {AbortController} controller
 */
export function releaseTrackerAbortController(controller) {
	activeControllers.delete(controller);
}

/** GENERATION_STOPPED handler: the user clicked the stop button (or ran /stop). */
export function onGenerationStopped() {
	const inFlight = activeControllers.size;
	for (const controller of activeControllers) controller.abort();
	activeControllers.clear();
	if (phaseDepth > 0) stopRequested = true;
	if (inFlight || phaseDepth > 0) log("Stop pressed: tracker generation cancelled", { requestsAborted: inFlight, mainGenerationWillBeCancelled: phaseDepth > 0 });
}
