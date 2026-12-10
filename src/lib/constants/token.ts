/**
 * @file token.ts
 * @description Action types and token constants.
 * @module lib/constants
 */
import { tokenConfig } from "@/config/tokenConfig";

// Protocol-driven action type keys to support dynamic peg assets
const pegType = tokenConfig.peg.type.toLowerCase().replace(/\s+/g, "-");

export const ACTION_TYPES = {
  FISSION: "fission",
  FUSION: "fusion",
  TRANSMUTE_TO_PEG: `transmute-to-${pegType}`,
  TRANSMUTE_FROM_PEG: `transmute-from-${pegType}`,
} as const;

export type ActionType = (typeof ACTION_TYPES)[keyof typeof ACTION_TYPES];

/**
 * Human-readable description of an action, naming the tickers of the assets involved,
 * e.g. "Fission of ERG into GAU and GAUC" or "Transmutation of GAUC into GAU".
 * Unknown action strings fall back to a capitalised, de-hyphenated form.
 */
export function describeAction(actionType: string): string {
  const base = tokenConfig.baseAsset.symbol;
  const stable = tokenConfig.stableAsset.symbol;
  const volatile = tokenConfig.volatileAsset.symbol;

  switch (actionType) {
    case ACTION_TYPES.FISSION:
      return `Fission of ${base} into ${stable} and ${volatile}`;
    case ACTION_TYPES.FUSION:
      return `Fusion of ${stable} and ${volatile} into ${base}`;
    case ACTION_TYPES.TRANSMUTE_TO_PEG:
      return `Transmutation of ${volatile} into ${stable}`;
    case ACTION_TYPES.TRANSMUTE_FROM_PEG:
      return `Transmutation of ${stable} into ${volatile}`;
    default: {
      const text = actionType.replace(/-/g, " ");
      return text.charAt(0).toUpperCase() + text.slice(1);
    }
  }
}
