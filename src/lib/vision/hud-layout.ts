export interface HudBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const HUD_WIDTH = 1280;
export const HUD_HEIGHT = 720;

// Left team agent icons (index 0 = outermost left, index 4 = innermost next to score)
export const LEFT_AGENT_SLOTS: HudBox[] = [
  { x: 297, y: 19, w: 28, h: 28 },
  { x: 341, y: 19, w: 28, h: 28 },
  { x: 385, y: 19, w: 28, h: 28 },
  { x: 429, y: 19, w: 28, h: 28 },
  { x: 473, y: 19, w: 28, h: 28 },
];

// Right team agent icons (index 0 = innermost next to score, index 4 = outermost right)
export const RIGHT_AGENT_SLOTS: HudBox[] = [
  { x: 780, y: 19, w: 28, h: 28 },
  { x: 824, y: 19, w: 28, h: 28 },
  { x: 868, y: 19, w: 28, h: 28 },
  { x: 912, y: 19, w: 28, h: 28 },
  { x: 956, y: 19, w: 28, h: 28 },
];

export const ALLY_SCORE_BOX: HudBox = { x: 532, y: 23, w: 34, h: 20 };
export const ENEMY_SCORE_BOX: HudBox = { x: 714, y: 23, w: 34, h: 20 };
export const ALLY_SCORE_YOLO_BOX: HudBox = { x: 524, y: 18, w: 48, h: 30 };
export const ENEMY_SCORE_YOLO_BOX: HudBox = { x: 706, y: 18, w: 48, h: 30 };
export const YOLO_SCORE_INPUT_SIZE = 128;
export const TIMER_BOX: HudBox = { x: 612, y: 20, w: 56, h: 26 };

export const HUD_TOP_STRIP_VIEWBOX: HudBox = { x: 260, y: 0, w: 760, h: 88 };

export const ALLY_BAR_SAMPLE: HudBox = { x: 504, y: 24, w: 22, h: 18 };
export const ENEMY_BAR_SAMPLE: HudBox = { x: 754, y: 24, w: 22, h: 18 };

export const TEMPLATE_SIZE = 24;
