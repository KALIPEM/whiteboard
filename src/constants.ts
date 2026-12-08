export const COLORS = [
  '#000000', // Black
  '#ef4444', // Red
  '#3b82f6', // Blue
  '#22c55e', // Green
  '#eab308', // Yellow
  '#a855f7', // Purple
];

export const TOOLS = {
  SELECT: 'select',
  PEN: 'pen',
  MARKER: 'marker',
  ERASER: 'eraser',
  AREA_ERASER: 'area_eraser',
  TEXT: 'text',
  LINE: 'line',
  QUICK_ARROW: 'quick_arrow',
  CIRCLE: 'circle',
  RECTANGLE: 'rectangle',
  PAN: 'pan',
} as const;

export type ToolType = (typeof TOOLS)[keyof typeof TOOLS];
