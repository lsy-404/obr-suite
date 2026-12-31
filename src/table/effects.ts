import type { TableItem } from "./items";
import type { View } from "./geometry";

// Runs the item's SkSL on WebGL: the language differs from GLSL in type names and the entry point.
let gl: WebGL2RenderingContext | null = null;
const programs = new Map<string, WebGLProgram | null>();

function context(): WebGL2RenderingContext | null {
  if (!gl) {
    gl = document.createElement("canvas").getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true });
    if (!gl) return null;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  return gl;
}
const VERTEX = "#version 300 es\nlayout(location=0) in vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
function translate(source: string): string {
  const body = source
    .replace(/\b(half|float)([234])x\2\b/g, "mat$2").replace(/\b(half|float)([234])\b/g, "vec$2").replace(/\bhalf\b/g, "float").replace(/\bint([234])\b/g, "ivec$1")
    .replace(/\bvec4\s+main\s*\(/, "vec4 skMain(");
  return `#version 300 es\nprecision highp float;\nout vec4 outColor;\nuniform vec4 obrFrame;\nuniform float obrHeight;\n${body}\nvoid main(){vec2 p=vec2(gl_FragCoord.x,obrHeight-gl_FragCoord.y);outColor=skMain(p*obrFrame.xy+obrFrame.zw);}`;
}
function program(gl: WebGL2RenderingContext, sksl: string): WebGLProgram | null {
  if (programs.has(sksl)) return programs.get(sksl)!;
  const p = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, translate(sksl)]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.warn("[table] shader", gl.getShaderInfoLog(shader));
    gl.attachShader(p, shader);
  }
  gl.linkProgram(p);
  const ok = gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
  programs.set(sksl, ok);
  return ok;
}

/** Paints the effect at the current transform, or over the whole viewport. */
export function drawEffect(ctx: CanvasRenderingContext2D, item: TableItem, view: View, screen: { width: number; height: number }): void {
  const gl = context(), p = gl && program(gl, item.sksl);
  if (!gl || !p) return;
  const whole = item.effectType === "VIEWPORT";
  const w = whole ? screen.width : item.width, h = whole ? screen.height : item.height;
  if (!(w > 0 && h > 0)) return;
  const k = whole ? 0.5 : Math.min(2, Math.max(0.05, view.scale * Math.abs(item.scale.x) * devicePixelRatio), 1024 / Math.max(w, h));
  const width = Math.max(1, Math.round(w * k)), height = Math.max(1, Math.round(h * k));
  const canvas = gl.canvas as HTMLCanvasElement;
  if (canvas.width < width || canvas.height < height) { canvas.width = Math.max(canvas.width, width); canvas.height = Math.max(canvas.height, height); }
  gl.viewport(0, 0, width, height);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, 0, width, height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(p);
  const at = (name: string) => gl.getUniformLocation(p, name);
  const world = whole ? 1 / (k * view.scale) : w / width;
  gl.uniform4f(at("obrFrame"), world, whole ? world : h / height, whole ? -view.position.x / view.scale : 0, whole ? -view.position.y / view.scale : 0);
  gl.uniform1f(at("obrHeight"), height);
  gl.uniform2f(at("size"), w, h);
  gl.uniformMatrix3fv(at("view"), false, [view.scale, 0, view.position.x, 0, view.scale, view.position.y, 0, 0, 1]);
  for (const { name, value } of item.uniforms ?? []) {
    const l = at(name);
    if (!l) continue;
    if (typeof value === "number") gl.uniform1f(l, value);
    else if (Array.isArray(value)) gl.uniformMatrix3fv(l, false, value);
    else if ("z" in value) gl.uniform3f(l, value.x, value.y, value.z);
    else gl.uniform2f(l, value.x, value.y);
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const top = canvas.height - height;
  if (whole) { ctx.save(); ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); ctx.drawImage(canvas, 0, top, width, height, 0, 0, w, h); ctx.restore(); }
  else ctx.drawImage(canvas, 0, top, width, height, 0, 0, w, h);
}
