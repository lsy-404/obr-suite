export const SELECT = "rodeo.owlbear.tool/select", MOVE = "rodeo.owlbear.tool/move", FOG = "rodeo.owlbear.tool/fog";
export const DRAW = "table/draw", TEXT = "table/text", MEASURE = "table/measure", POINT = "table/point";

export interface NativeTool { id: string; label: string; icon: string; key: string; gm?: boolean }
export const NATIVE_TOOLS: NativeTool[] = [
  { id: MOVE, label: "移动", icon: "move", key: "v" },
  { id: SELECT, label: "框选", icon: "marquee", key: "s" },
  { id: MEASURE, label: "测距", icon: "ruler", key: "m" },
  { id: POINT, label: "指示", icon: "point", key: "p" },
  { id: DRAW, label: "绘制", icon: "pen", key: "d" },
  { id: TEXT, label: "文字", icon: "text", key: "t" },
  { id: FOG, label: "迷雾", icon: "fog", key: "f", gm: true },
];
export const NATIVE_MODES: Record<string, { id: string; label: string; icon: string }[]> = {
  [DRAW]: [
    { id: "table/draw/pen", label: "画笔", icon: "pen" },
    { id: "table/draw/line", label: "直线", icon: "line" },
    { id: "table/draw/rect", label: "矩形", icon: "rect" },
    { id: "table/draw/circle", label: "圆形", icon: "circle" },
  ],
  [FOG]: [
    { id: "table/fog/select", label: "选择迷雾", icon: "move" },
    { id: "table/fog/rect", label: "矩形迷雾", icon: "rect" },
    { id: "table/fog/circle", label: "圆形迷雾", icon: "circle" },
    { id: "table/fog/polygon", label: "多边形迷雾", icon: "polygon" },
  ],
};
