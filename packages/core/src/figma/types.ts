/** The parts of the Figma REST API node format (GET /v1/files/:key/nodes) the importer reads. */

export interface FigmaColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface FigmaPaint {
  type: "SOLID" | "GRADIENT_LINEAR" | "GRADIENT_RADIAL" | "GRADIENT_ANGULAR" | "GRADIENT_DIAMOND" | "IMAGE" | "EMOJI" | "VIDEO" | string;
  visible?: boolean;
  opacity?: number;
  color?: FigmaColor;
  gradientStops?: { position: number; color: FigmaColor }[];
  gradientHandlePositions?: { x: number; y: number }[];
  /** IMAGE paints: the file's image id (resolved to a URL by GET /v1/files/:key/images). */
  imageRef?: string;
  scaleMode?: "FILL" | "FIT" | "TILE" | "STRETCH" | string;
}

export interface FigmaEffect {
  type: "DROP_SHADOW" | "INNER_SHADOW" | "LAYER_BLUR" | "BACKGROUND_BLUR" | string;
  visible?: boolean;
  radius?: number;
}

export interface FigmaTypeStyle {
  fontFamily?: string;
  fontWeight?: number;
  fontSize?: number;
  italic?: boolean;
  textAlignHorizontal?: "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";
  lineHeightPx?: number;
  letterSpacing?: number;
  textCase?: "ORIGINAL" | "UPPER" | "LOWER" | "TITLE" | string;
  textDecoration?: "NONE" | "UNDERLINE" | "STRIKETHROUGH" | string;
}

export interface FigmaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Sizing = "FIXED" | "HUG" | "FILL";

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  children?: FigmaNode[];
  absoluteBoundingBox?: FigmaRect | null;
  layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL" | "GRID";
  layoutWrap?: "NO_WRAP" | "WRAP";
  itemSpacing?: number;
  counterAxisSpacing?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  primaryAxisAlignItems?: "MIN" | "CENTER" | "MAX" | "SPACE_BETWEEN";
  counterAxisAlignItems?: "MIN" | "CENTER" | "MAX" | "BASELINE";
  layoutSizingHorizontal?: Sizing;
  layoutSizingVertical?: Sizing;
  layoutGrow?: number;
  layoutAlign?: "INHERIT" | "STRETCH" | "MIN" | "CENTER" | "MAX";
  layoutPositioning?: "AUTO" | "ABSOLUTE";
  gridColumnCount?: number;
  gridRowGap?: number;
  gridColumnGap?: number;
  fills?: FigmaPaint[];
  strokes?: FigmaPaint[];
  strokeWeight?: number;
  cornerRadius?: number;
  rectangleCornerRadii?: [number, number, number, number];
  effects?: FigmaEffect[];
  opacity?: number;
  clipsContent?: boolean;
  characters?: string;
  style?: FigmaTypeStyle;
  fillGeometry?: { path: string; windingRule?: "NONZERO" | "EVENODD" | string }[];
  /** Outline of the stroke as a fill shape (geometry=paths): how line icons are drawn. */
  strokeGeometry?: { path: string; windingRule?: "NONZERO" | "EVENODD" | string }[];
}
