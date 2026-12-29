/** Portable fixed-source test loader; accepted module bytes are not rewritten. */
import { loadAcceptedMemory, loadAcceptedEligibility, acceptedPins } from '../source-tools/components.mjs';
export const memory = await loadAcceptedMemory();
const pure = await loadAcceptedEligibility();
export const eligibility = pure.eligibility;
export const semantics = pure.semantics;
export const pins = acceptedPins;
