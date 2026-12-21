// Ink semantics shared by components: the 5-level call scale (NYC Surf Co), its pill and bar inks, and the
// wind-relation inks.

import type { Call } from '../../contract/payload'
import { INK, type InkName } from '../tokens'

export type { Call }

/** Pill variants (Figma component set "Pill", property Ink). */
export type PillInk = 'Red' | 'Yellow' | 'Green' | 'Blue' | 'Black' | 'Outline'

export const CALLS: readonly Call[] = ["DON'T BOTHER", 'WORTH A LOOK', 'GO SURF', 'FIRING', 'ALL-TIME']

/** 0 (DON'T BOTHER) … 4 (ALL-TIME). Unknown strings rank 0. */
export function callRank(call: Call | string): number {
  return Math.max(0, CALLS.indexOf(call as Call))
}

/** Pill ink for a call (figma-history 012): red, yellow, green, blue, black. */
export function callPillInk(call: Call | string): PillInk {
  return (['Red', 'Yellow', 'Green', 'Blue', 'Black'] as const)[callRank(call)]
}

/** Week rating bar / State Tile fill ink for a call. */
export function callInk(call: Call | string): InkName {
  return (['red', 'yellow', 'green', 'blue', 'black'] as const)[callRank(call)]
}

/** The contrast ink for text drawn on a filled ink: black on yellow and paper, paper on everything else. */
export function onInk(fill: InkName): string {
  return fill === 'yellow' || fill === 'paper' ? INK.black : INK.paper
}

/** Pill ink for a wind relation: offshore green, cross-shore yellow, onshore red. */
export function windPillInk(relation: 'offshore' | 'cross-shore' | 'onshore' | string): PillInk {
  return relation === 'offshore' ? 'Green' : relation === 'onshore' ? 'Red' : 'Yellow'
}
