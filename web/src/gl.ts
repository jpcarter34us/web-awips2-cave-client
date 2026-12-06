// WebGL2 primitives: colour-mapped image meshes and anti-aliased thick lines.
const IMG_VS = `#version 300 es
layout(location=0) in vec2 p; layout(location=1) in vec2 t; uniform vec2 c; uniform vec2 s; out vec2 uv;
void main(){ uv=t; gl_Position=vec4((p-c)*s,0.,1.); }`;
const IMG_FS = `#version 300 es
precision highp float; precision highp usampler2D;
in vec2 uv; out vec4 o; uniform usampler2D data; uniform sampler2D lut;
uniform vec2 so; uniform vec2 rng; uniform float alpha, bright; uniform int mode; uniform bool smoothIt; uniform vec2 clip;
vec4 color(float v){
  if(mode==1) return texelFetch(lut, ivec2(int(v),0),0);
  v=v*so.x+so.y; if(v<clip.x||v>clip.y) return vec4(0.);
  return texture(lut, vec2(clamp((v-rng.x)/(rng.y-rng.x),0.002,0.998),.5));
}
void main(){
  ivec2 n=textureSize(data,0); vec2 q=uv*vec2(n);
  vec4 k;
  if(mode==0&&smoothIt){
    q-=.5; ivec2 i=ivec2(floor(q)); vec2 f=q-vec2(i); float w=0.,a=0.;
    for(int y=0;y<2;y++)for(int x=0;x<2;x++){ uint r=texelFetch(data,clamp(i+ivec2(x,y),ivec2(0),n-1),0).r;
      float g=(x==0?1.-f.x:f.x)*(y==0?1.-f.y:f.y); if(r!=65535u){ a+=g*float(r); w+=g; } }
    if(w<.5) discard; k=color(a/w);
  } else { uint r=texelFetch(data,clamp(ivec2(q),ivec2(0),n-1),0).r; if(mode==0&&r==65535u) discard; k=color(float(r)); }
  if(k.a<.01) discard; o=vec4(k.rgb*bright,1.)*k.a*alpha; }`;
/** Ready-made colour (RGB composites): alpha 0 marks missing pixels. */
const RGB_FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D rgb; uniform float alpha, bright;
void main(){ vec4 k=texture(rgb,uv); if(k.a<.01) discard; o=vec4(min(k.rgb*bright,1.),1.)*k.a*alpha; }`;
const LINE_VS = `#version 300 es
layout(location=0) in vec2 a; layout(location=1) in vec2 b; layout(location=2) in float d;
uniform vec2 c; uniform vec2 s; uniform vec2 vp; uniform float w; out float edge; out float dist;
void main(){
  vec2 A=(a-c)*s*vp*.5, B=(b-c)*s*vp*.5; vec2 D=B-A; float L=length(D); D=L>0.?D/L:vec2(1,0); vec2 N=vec2(-D.y,D.x);
  float e=(gl_VertexID&1)==0?-1.:1.; bool end=gl_VertexID>1; float hw=w*.5+.7;
  vec2 P=(end?B+D*.4:A-D*.4)+N*e*hw; edge=e*hw; dist=d*s.x*vp.x*.5+(end?L:0.);
  gl_Position=vec4(P/(vp*.5),0.,1.); }`;
const LINE_FS = `#version 300 es
precision highp float; in float edge; in float dist; uniform vec4 col; uniform float w, per; uniform float pat[8]; out vec4 o;
void main(){
  if(per>0.){ float m=mod(dist,per), acc=0.; bool on=true; for(int i=0;i<8;i++){ acc+=pat[i]; if(m<acc) break; on=!on; } if(!on) discard; }
  float a=clamp(w*.5+.5-abs(edge),0.,1.)*col.a; if(a<.01)discard; o=vec4(col.rgb*a,a); }`;

export interface View { cx: number; cy: number; mpp: number; w: number; h: number } // centre (m), metres per device px, size px
export interface Mesh { vao: WebGLVertexArrayObject; n: number; bufs: WebGLBuffer[] }
export interface Lines { vao: WebGLVertexArrayObject; n: number; buf: WebGLBuffer }
export interface ImgStyle { mode: 0 | 1; scale: number; offset: number; min: number; max: number; clipLo: number; clipHi: number; alpha: number; bright: number; smooth: boolean }

export class GL {
  g: WebGL2RenderingContext; img: WebGLProgram; line: WebGLProgram; rgb: WebGLProgram; private u = new Map<string, WebGLUniformLocation | null>();
  constructor(canvas: HTMLCanvasElement) {
    const g = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
    if (!g) throw new Error('WebGL2 is required'); this.g = g;
    this.img = this.prog(IMG_VS, IMG_FS); this.line = this.prog(LINE_VS, LINE_FS); this.rgb = this.prog(IMG_VS, RGB_FS);
    g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
  }
  private prog(v: string, f: string) {
    const g = this.g, p = g.createProgram()!;
    for (const [t, s] of [[g.VERTEX_SHADER, v], [g.FRAGMENT_SHADER, f]] as const) {
      const sh = g.createShader(t)!; g.shaderSource(sh, s); g.compileShader(sh);
      if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(sh) ?? 'shader');
      g.attachShader(p, sh);
    }
    g.linkProgram(p); return p;
  }
  private loc(p: WebGLProgram, n: string) {
    const k = (p === this.img ? 'i' : p === this.rgb ? 'r' : 'l') + n;
    if (!this.u.has(k)) this.u.set(k, this.g.getUniformLocation(p, n)); return this.u.get(k)!;
  }
  texture(w: number, h: number, d: Uint16Array | Uint8Array): WebGLTexture {
    const g = this.g, t = g.createTexture()!; g.bindTexture(g.TEXTURE_2D, t); g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    if (d instanceof Uint16Array) g.texImage2D(g.TEXTURE_2D, 0, g.R16UI, w, h, 0, g.RED_INTEGER, g.UNSIGNED_SHORT, d);
    else g.texImage2D(g.TEXTURE_2D, 0, g.R8UI, w, h, 0, g.RED_INTEGER, g.UNSIGNED_BYTE, d);
    this.params(g.NEAREST); return t;
  }
  /** RGBA8 image, smoothed when magnified. */
  rgbaTexture(w: number, h: number, d: Uint8Array): WebGLTexture {
    const g = this.g, t = g.createTexture()!; g.bindTexture(g.TEXTURE_2D, t); g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, w, h, 0, g.RGBA, g.UNSIGNED_BYTE, d); this.params(g.LINEAR); return t;
  }
  lut(rgba: Uint8Array): WebGLTexture {
    const g = this.g, t = g.createTexture()!; g.bindTexture(g.TEXTURE_2D, t);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, rgba.length / 4, 1, 0, g.RGBA, g.UNSIGNED_BYTE, rgba); this.params(g.NEAREST); return t;
  }
  private params(f: number) {
    const g = this.g; for (const k of [g.TEXTURE_MIN_FILTER, g.TEXTURE_MAG_FILTER]) g.texParameteri(g.TEXTURE_2D, k, f);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  }
  mesh(verts: Float32Array, idx: Uint32Array): Mesh {
    const g = this.g, vao = g.createVertexArray()!; g.bindVertexArray(vao);
    const b = g.createBuffer()!; g.bindBuffer(g.ARRAY_BUFFER, b); g.bufferData(g.ARRAY_BUFFER, verts, g.STATIC_DRAW);
    g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 16, 0);
    g.enableVertexAttribArray(1); g.vertexAttribPointer(1, 2, g.FLOAT, false, 16, 8);
    const e = g.createBuffer()!; g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, e); g.bufferData(g.ELEMENT_ARRAY_BUFFER, idx, g.STATIC_DRAW);
    g.bindVertexArray(null); return { vao, n: idx.length, bufs: [b, e] };
  }
  /** Segments as x0,y0,x1,y1,distance-along. */
  lines(seg: Float32Array): Lines {
    const g = this.g, vao = g.createVertexArray()!; g.bindVertexArray(vao);
    const buf = g.createBuffer()!; g.bindBuffer(g.ARRAY_BUFFER, buf); g.bufferData(g.ARRAY_BUFFER, seg, g.STATIC_DRAW);
    for (const [i, n, o] of [[0, 2, 0], [1, 2, 8], [2, 1, 16]]) { g.enableVertexAttribArray(i); g.vertexAttribPointer(i, n, g.FLOAT, false, 20, o); g.vertexAttribDivisor(i, 1); }
    g.bindVertexArray(null); return { vao, n: seg.length / 5, buf };
  }
  free(x: { mesh?: Mesh; lines?: Lines; tex?: WebGLTexture }) {
    const g = this.g;
    if (x.mesh) { g.deleteVertexArray(x.mesh.vao); x.mesh.bufs.forEach(b => g.deleteBuffer(b)); }
    if (x.lines) { g.deleteVertexArray(x.lines.vao); g.deleteBuffer(x.lines.buf); }
    if (x.tex) g.deleteTexture(x.tex);
  }
  private view(p: WebGLProgram, v: View) {
    const g = this.g; g.useProgram(p); g.uniform2f(this.loc(p, 'c'), v.cx, v.cy);
    g.uniform2f(this.loc(p, 's'), 2 / (v.w * v.mpp), 2 / (v.h * v.mpp));
  }
  drawImage(v: View, m: Mesh, tex: WebGLTexture, lut: WebGLTexture, st: ImgStyle) {
    const g = this.g, p = this.img; this.view(p, v);
    g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, tex); g.uniform1i(this.loc(p, 'data'), 0);
    g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, lut); g.uniform1i(this.loc(p, 'lut'), 1); g.activeTexture(g.TEXTURE0);
    g.uniform2f(this.loc(p, 'so'), st.scale, st.offset); g.uniform2f(this.loc(p, 'rng'), st.min, st.max); g.uniform2f(this.loc(p, 'clip'), st.clipLo, st.clipHi);
    g.uniform1f(this.loc(p, 'alpha'), st.alpha); g.uniform1f(this.loc(p, 'bright'), st.bright); g.uniform1i(this.loc(p, 'mode'), st.mode); g.uniform1i(this.loc(p, 'smoothIt'), st.smooth ? 1 : 0);
    g.bindVertexArray(m.vao); g.drawElements(g.TRIANGLES, m.n, g.UNSIGNED_INT, 0); g.bindVertexArray(null);
  }
  drawRGB(v: View, m: Mesh, tex: WebGLTexture, alpha: number, bright: number) {
    const g = this.g, p = this.rgb; this.view(p, v);
    g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, tex); g.uniform1i(this.loc(p, 'rgb'), 0);
    g.uniform1f(this.loc(p, 'alpha'), alpha); g.uniform1f(this.loc(p, 'bright'), bright);
    g.bindVertexArray(m.vao); g.drawElements(g.TRIANGLES, m.n, g.UNSIGNED_INT, 0); g.bindVertexArray(null);
  }
  /** dash: a run length for equal dashes and gaps, or on/off run lengths (device px, up to 8); 0 or [] is solid. */
  drawLines(v: View, l: Lines, rgb: string, width: number, dash: number | number[] = 0, alpha = 1) {
    const g = this.g, p = this.line; this.view(p, v); const n = parseInt(rgb.slice(1), 16);
    const pat = (typeof dash === 'number' ? (dash > 0 ? [dash, dash] : []) : dash).slice(0, 8), per = pat.length >= 2 ? pat.reduce((a, b) => a + b, 0) : 0, arr = new Float32Array(8); arr.set(pat);
    g.uniform2f(this.loc(p, 'vp'), v.w, v.h); g.uniform1f(this.loc(p, 'w'), width); g.uniform1f(this.loc(p, 'per'), per); g.uniform1fv(this.loc(p, 'pat[0]'), arr);
    g.uniform4f(this.loc(p, 'col'), (n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, alpha);
    g.bindVertexArray(l.vao); g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, l.n); g.bindVertexArray(null);
  }
}
