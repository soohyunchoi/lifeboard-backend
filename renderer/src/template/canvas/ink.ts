/** The six Spectra 6 inks as panel-sim hex (assets/tokens.json `inks.*.sim`). The canvas SVGs use nothing else. */
export const INK = {
  black: '#141414',
  paper: '#F3F0E7',
  red: '#C3352B',
  yellow: '#EDC531',
  green: '#2E7A4B',
  blue: '#284C9E',
} as const

export type InkName = keyof typeof INK
