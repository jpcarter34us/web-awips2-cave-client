// 3D Radar renderer (WebGL2). Opaque things (terrain, map lines, slice planes, the box) go into an
// offscreen buffer with depth; the volume is then ray-marched over it, stopping at that depth.
import { viewProj, type Orbit, type Transfer, type Vol, type V3, FIELD_INFO } from './r3dcalc.ts';

const QUAD_VS = `#version 300 es
layout(location=0) in vec2 p; out vec2 ndc; void main(){ ndc=p; gl_Position=vec4(p,0.,1.); }`;
const COPY_FS = `#version 300 es
precision highp float; in vec2 ndc; out vec4 o; uniform sampler2D img; void main(){ o=texture(img, ndc*.5+.5); }`;
const VOL_FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 ndc; out vec4 o;
uniform mat4 inv; uniform vec3 blo, bhi, texel; uniform sampler3D vol; uniform sampler2D lut, depth;
uniform float vlo, vstep, cmin, cmax, tlo, thi, opac, stepW, kmPerW; uniform int ramp, mode, nIso, light; uniform float iso[3], isoA[3]; uniform vec2 res;
float val(float r){ return vlo+(r*255.-2.)*vstep; }
float mag(float v){ return ramp==2?abs(v):v; }
float alphaOf(float v){ float x=mag(v), span=max(1e-6,thi-tlo);
  if(ramp==1){ if(x>thi||x<tlo) return 0.; return opac*(.12+.88*min(1.,(thi-x)/span)); }
  if(x<tlo) return 0.; return opac*(.12+.88*min(1.,(x-tlo)/span)); }
vec3 colorOf(float v){ return texture(lut, vec2(clamp((v-cmin)/(cmax-cmin),.002,.998),.5)).rgb; }
vec3 normalAt(vec3 t){
  vec3 e=texel; vec3 g=vec3(texture(vol,t+vec3(e.x,0,0)).r-texture(vol,t-vec3(e.x,0,0)).r, texture(vol,t+vec3(0,e.y,0)).r-texture(vol,t-vec3(0,e.y,0)).r, texture(vol,t+vec3(0,0,e.z)).r-texture(vol,t-vec3(0,0,e.z)).r);
  g/=(bhi-blo)*e*2.; float l=length(g); return l>1e-6?g/l:vec3(0,0,1); }
const vec3 L=normalize(vec3(-.45,-.6,.66));
float shade(vec3 n, vec3 d){ float a=abs(dot(n,L)); float s=pow(max(0.,dot(reflect(-L,n*sign(dot(n,-d))),-d)),24.); return .38+.62*a+.25*s; }
void main(){
  vec4 a=inv*vec4(ndc,-1.,1.), b=inv*vec4(ndc,1.,1.); vec3 p0=a.xyz/a.w, d=normalize(b.xyz/b.w-p0);
  vec3 id=1./d, u=(blo-p0)*id, w=(bhi-p0)*id, mn=min(u,w), mx=max(u,w);
  float t0=max(max(mn.x,mn.y),max(mn.z,0.)), t1=min(min(mx.x,mx.y),mx.z); if(t0>=t1) discard;
  float dz=texture(depth, gl_FragCoord.xy/res).r;
  if(dz<1.){ vec4 q=inv*vec4(ndc,dz*2.-1.,1.); t1=min(t1, dot(q.xyz/q.w-p0,d)); }
  float jit=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
  float t=t0+jit*stepW; vec4 acc=vec4(0.); float prev=0.; bool first=true; vec3 sz=bhi-blo;
  for(int i=0;i<1200;i++){
    if(t>t1||acc.a>.97) break;
    vec3 p=p0+d*t, tt=(p-blo)/sz; vec2 s=texture(vol,tt).rg; float v=val(s.r), x=mag(v);
    if((mode&2)!=0 && !first){
      for(int k=0;k<3;k++){ if(k>=nIso) break; float lv=iso[k];
        if((prev<lv)!=(x<lv)){ vec3 n=normalAt(tt); float sh=shade(n,d); vec3 c=colorOf(ramp==2?sign(v)*lv:lv)*sh; float al=isoA[k];
          acc.rgb+=(1.-acc.a)*c*al; acc.a+=(1.-acc.a)*al; } }
    }
    if((mode&1)!=0){ float al=alphaOf(v)*smoothstep(.25,.75,s.g);
      if(al>0.){ al=1.-pow(1.-min(al,.995), stepW*kmPerW); vec3 c=colorOf(v); if(light==1) c*=shade(normalAt(tt),d);
        acc.rgb+=(1.-acc.a)*c*al; acc.a+=(1.-acc.a)*al; } }
    prev=x; first=false; t+=stepW;
  }
  if(acc.a<.004) discard; o=acc; }`;
const MESH_VS = `#version 300 es
layout(location=0) in vec3 p; layout(location=1) in vec3 n; uniform mat4 vp; uniform float exag, lift; out vec3 nn; out float hm; out vec2 xy;
void main(){ nn=normalize(vec3(n.xy, n.z*exag)); hm=p.z; xy=p.xy; gl_Position=vp*vec4(p.xy,p.z*exag+lift,1.); }`;
const TERR_FS = `#version 300 es
precision highp float; in vec3 nn; in float hm; in vec2 xy; out vec4 o; uniform sampler2D gnd; uniform int useG; uniform float km;
void main(){ vec3 L=normalize(vec3(-.45,-.6,.66)); float k=clamp(hm/2.6,0.,1.);
  vec3 base=mix(vec3(.13,.17,.12),vec3(.3,.27,.2),smoothstep(0.,.6,k)); base=mix(base,vec3(.42,.42,.42),smoothstep(.6,1.,k));
  float lit=.45+.75*max(0.,dot(normalize(nn),L)); base*=lit;
  if(useG==1){ vec4 c=texture(gnd, xy/km+.5); base=mix(base, c.rgb*(.55+.45*lit), c.a); }
  o=vec4(base,1.); }`;
const LINE_VS = `#version 300 es
layout(location=0) in vec3 p; uniform mat4 vp; uniform float exag, lift; void main(){ gl_Position=vp*vec4(p.xy,p.z*exag+lift,1.); }`;
const LINE_FS = `#version 300 es
precision highp float; uniform vec4 col; out vec4 o; void main(){ o=col; }`;
const SLICE_VS = `#version 300 es
layout(location=0) in vec3 p; uniform mat4 vp; out vec3 wp; void main(){ wp=p; gl_Position=vp*vec4(p,1.); }`;
const SLICE_FS = `#version 300 es
precision highp float; precision highp sampler3D; in vec3 wp; out vec4 o;
uniform vec3 blo, bhi; uniform sampler3D vol; uniform sampler2D lut; uniform float vlo, vstep, cmin, cmax, clip;
void main(){ vec2 s=texture(vol,(wp-blo)/(bhi-blo)).rg; if(s.g<.5) discard; float v=vlo+(s.r*255.-2.)*vstep; if(v<clip) discard;
  o=vec4(texture(lut, vec2(clamp((v-cmin)/(cmax-cmin),.002,.998),.5)).rgb,1.); }`;

export interface Slice { kind: 'z' | 'x' | 'y' | 'line'; at?: number; a?: [number, number]; b?: [number, number] }
export interface LineSet { segs: number[][]; color: [number, number, number]; alpha: number }
export interface DrawOpts { orbit: Orbit; exag: number; transfer: Transfer; mode: number; iso: number[]; isoA: number[]; light: boolean; slices: Slice[]; fast: boolean; marks: { x: number; y: number; zKm: number }[];
  /** Rings round the box at heights (km MSL), e.g. the 0 °C and −20 °C levels. */
  levels?: { zKm: number; rgb: [number, number, number] }[]; }

export class Renderer3D {
  g: WebGL2RenderingContext; private p: Record<string, WebGLProgram> = {}; private u = new Map<string, WebGLUniformLocation | null>();
  private quad: WebGLVertexArrayObject; private volTex: WebGLTexture | null = null; private lut: WebGLTexture; private fbo: WebGLFramebuffer; private col: WebGLTexture; private dep: WebGLTexture; private fw = 0; private fh = 0;
  private terr: { vao: WebGLVertexArrayObject; n: number; bufs: WebGLBuffer[] } | null = null; private lines: { vao: WebGLVertexArrayObject; n: number; buf: WebGLBuffer; color: number[]; alpha: number }[] = [];
  private gnd: WebGLTexture; private hasG = false;
  private dyn: { vao: WebGLVertexArrayObject; buf: WebGLBuffer }; vol: Vol | null = null; cmin = 0; cmax = 1; private texel: V3 = [0, 0, 0];
  constructor(public canvas: HTMLCanvasElement) {
    const g = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true }); if (!g) throw new Error('WebGL2 is required for 3D Radar'); this.g = g;
    this.p.copy = this.prog(QUAD_VS, COPY_FS); this.p.vol = this.prog(QUAD_VS, VOL_FS); this.p.terr = this.prog(MESH_VS, TERR_FS); this.p.line = this.prog(LINE_VS, LINE_FS); this.p.slice = this.prog(SLICE_VS, SLICE_FS);
    this.quad = g.createVertexArray()!; g.bindVertexArray(this.quad); const b = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, b); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW); g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    this.dyn = { vao: g.createVertexArray()!, buf: g.createBuffer()! }; g.bindVertexArray(this.dyn.vao); g.bindBuffer(g.ARRAY_BUFFER, this.dyn.buf); g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 3, g.FLOAT, false, 0, 0); g.bindVertexArray(null);
    this.lut = g.createTexture()!; this.gnd = g.createTexture()!; this.col = g.createTexture()!; this.dep = g.createTexture()!; this.fbo = g.createFramebuffer()!;
  }
  private prog(v: string, f: string) {
    const g = this.g, p = g.createProgram()!;
    for (const [t, s] of [[g.VERTEX_SHADER, v], [g.FRAGMENT_SHADER, f]] as const) { const sh = g.createShader(t)!; g.shaderSource(sh, s); g.compileShader(sh); if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(sh) ?? 'shader'); g.attachShader(p, sh); }
    g.linkProgram(p); if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(p) ?? 'link'); return p;
  }
  private U(p: WebGLProgram, n: string) { const k = `${this.progName(p)}:${n}`; if (!this.u.has(k)) this.u.set(k, this.g.getUniformLocation(p, n)); return this.u.get(k)!; }
  private progName(p: WebGLProgram) { return Object.keys(this.p).find(k => this.p[k] === p)!; }
  /** Upload a volume: R the value code (empty cells take the field's neutral value), G 1 where there is an echo. */
  setVolume(v: Vol) {
    const g = this.g, { n, nz } = v.h, f = FIELD_INFO[v.h.field], fill = Math.max(2, Math.min(255, Math.round((f.neutral - v.h.lo) / v.h.step) + 2));
    const rg = new Uint8Array(n * n * nz * 2);
    for (let i = 0, m = v.q.length; i < m; i++) { const c = v.q[i]; if (c >= 2) { rg[i * 2] = c; rg[i * 2 + 1] = 255; } else rg[i * 2] = fill; }
    if (!this.volTex) this.volTex = g.createTexture();
    g.bindTexture(g.TEXTURE_3D, this.volTex); g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    g.texImage3D(g.TEXTURE_3D, 0, g.RG8, n, n, nz, 0, g.RG, g.UNSIGNED_BYTE, rg);
    for (const [k, val] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_R, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_3D, k, val);
    this.vol = v; this.texel = [1 / n, 1 / n, 1 / nz];
  }
  setColormap(bytes: Uint8Array, min: number, max: number) {
    const g = this.g; g.bindTexture(g.TEXTURE_2D, this.lut); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, 256, 1, 0, g.RGBA, g.UNSIGNED_BYTE, bytes);
    for (const [k, val] of [[g.TEXTURE_MIN_FILTER, g.NEAREST], [g.TEXTURE_MAG_FILTER, g.NEAREST], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, k, val);
    this.cmin = min; this.cmax = max;
  }
  /** A ground map (n x n RGBA, row 0 south) draped on the terrain, or null for none. */
  setGround(rgba: Uint8Array | null, n: number) {
    const g = this.g; this.hasG = !!rgba; if (!rgba) return;
    g.bindTexture(g.TEXTURE_2D, this.gnd); g.pixelStorei(g.UNPACK_ALIGNMENT, 1); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, n, n, 0, g.RGBA, g.UNSIGNED_BYTE, rgba);
    for (const [k, val] of [[g.TEXTURE_MIN_FILTER, g.NEAREST], [g.TEXTURE_MAG_FILTER, g.NEAREST], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, k, val);
  }
  /** Terrain heights (m) on an n x n grid over a box km wide; null for a flat dark ground. */
  setTerrain(t: Int16Array | null, n: number, km: number) {
    const g = this.g; if (this.terr) { for (const b of this.terr.bufs) g.deleteBuffer(b); g.deleteVertexArray(this.terr.vao); }
    const m = t ? Math.min(n, 200) : 2, H = km / 2, hk = (i: number, j: number) => t ? t[Math.round(j / (m - 1) * (n - 1)) * n + Math.round(i / (m - 1) * (n - 1))] / 1000 : 0;
    const pos = new Float32Array(m * m * 3), nor = new Float32Array(m * m * 3), dx = km / (m - 1);
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      const o = (j * m + i) * 3; pos[o] = -H + i * dx; pos[o + 1] = -H + j * dx; pos[o + 2] = hk(i, j);
      const gx = (hk(Math.min(m - 1, i + 1), j) - hk(Math.max(0, i - 1), j)) / (2 * dx), gy = (hk(i, Math.min(m - 1, j + 1)) - hk(i, Math.max(0, j - 1))) / (2 * dx), l = Math.hypot(gx, gy, 1);
      nor[o] = -gx / l; nor[o + 1] = -gy / l; nor[o + 2] = 1 / l;
    }
    const idx = new Uint32Array((m - 1) * (m - 1) * 6); let k = 0;
    for (let j = 0; j < m - 1; j++) for (let i = 0; i < m - 1; i++) { const a = j * m + i, b = a + 1, c = a + m, d = c + 1; idx.set([a, b, d, a, d, c], k); k += 6; }
    const vao = g.createVertexArray()!; g.bindVertexArray(vao); const bufs: WebGLBuffer[] = [];
    for (const [loc, arr] of [[0, pos], [1, nor]] as const) { const b = g.createBuffer()!; bufs.push(b); g.bindBuffer(g.ARRAY_BUFFER, b); g.bufferData(g.ARRAY_BUFFER, arr, g.STATIC_DRAW); g.enableVertexAttribArray(loc); g.vertexAttribPointer(loc, 3, g.FLOAT, false, 0, 0); }
    const ib = g.createBuffer()!; bufs.push(ib); g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, ib); g.bufferData(g.ELEMENT_ARRAY_BUFFER, idx, g.STATIC_DRAW); g.bindVertexArray(null);
    this.terr = { vao, n: idx.length, bufs };
  }
  /** Map line sets in grid km; z (km MSL) per vertex comes from ground(). */
  setLines(sets: LineSet[], ground: (x: number, y: number) => number) {
    const g = this.g; for (const l of this.lines) { g.deleteBuffer(l.buf); g.deleteVertexArray(l.vao); } this.lines = [];
    for (const s of sets) {
      let n = 0; for (const seg of s.segs) n += (seg.length / 2 - 1) * 2;
      const v = new Float32Array(n * 3); let o = 0;
      for (const seg of s.segs) for (let i = 0; i + 3 < seg.length; i += 2) for (const q of [i, i + 2]) { v[o++] = seg[q]; v[o++] = seg[q + 1]; v[o++] = ground(seg[q], seg[q + 1]) / 1000; }
      const vao = g.createVertexArray()!, buf = g.createBuffer()!; g.bindVertexArray(vao); g.bindBuffer(g.ARRAY_BUFFER, buf); g.bufferData(g.ARRAY_BUFFER, v, g.STATIC_DRAW); g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 3, g.FLOAT, false, 0, 0); g.bindVertexArray(null);
      this.lines.push({ vao, n, buf, color: s.color.map(c => c / 255), alpha: s.alpha });
    }
  }
  private target(w: number, h: number) {
    const g = this.g; if (w === this.fw && h === this.fh) return; this.fw = w; this.fh = h;
    g.bindTexture(g.TEXTURE_2D, this.col); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, w, h, 0, g.RGBA, g.UNSIGNED_BYTE, null);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
    g.bindTexture(g.TEXTURE_2D, this.dep); g.texImage2D(g.TEXTURE_2D, 0, g.DEPTH_COMPONENT24, w, h, 0, g.DEPTH_COMPONENT, g.UNSIGNED_INT, null);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
    g.bindFramebuffer(g.FRAMEBUFFER, this.fbo); g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, this.col, 0); g.framebufferTexture2D(g.FRAMEBUFFER, g.DEPTH_ATTACHMENT, g.TEXTURE_2D, this.dep, 0); g.bindFramebuffer(g.FRAMEBUFFER, null);
  }
  private drawDyn(prog: WebGLProgram, verts: number[], mode: number) {
    const g = this.g; g.bindVertexArray(this.dyn.vao); g.bindBuffer(g.ARRAY_BUFFER, this.dyn.buf); g.bufferData(g.ARRAY_BUFFER, new Float32Array(verts), g.STREAM_DRAW); g.useProgram(prog); g.drawArrays(mode, 0, verts.length / 3);
  }
  /** Draw a frame; returns the view-projection used (for picking and labels). */
  draw(o: DrawOpts) {
    const g = this.g, c = this.canvas, w = c.width, h = c.height, v = this.vol; this.target(w, h);
    const { vp, inv } = viewProj(o.orbit, w / h), km = v?.h.km ?? 240, H = km / 2, top = (v?.h.ztop ?? 16000) / 1000 * o.exag, blo: V3 = [-H, -H, 0], bhi: V3 = [H, H, top];
    // Opaque pass
    g.bindFramebuffer(g.FRAMEBUFFER, this.fbo); g.viewport(0, 0, w, h); g.clearColor(.035, .045, .06, 1); g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
    g.enable(g.DEPTH_TEST); g.disable(g.BLEND);
    if (this.terr) {
      const p = this.p.terr; g.useProgram(p); g.uniformMatrix4fv(this.U(p, 'vp'), false, vp); g.uniform1f(this.U(p, 'exag'), o.exag); g.uniform1f(this.U(p, 'lift'), 0);
      g.uniform1i(this.U(p, 'useG'), this.hasG ? 1 : 0); g.uniform1f(this.U(p, 'km'), km); g.activeTexture(g.TEXTURE3); g.bindTexture(g.TEXTURE_2D, this.gnd); g.uniform1i(this.U(p, 'gnd'), 3);
      g.bindVertexArray(this.terr.vao); g.drawElements(g.TRIANGLES, this.terr.n, g.UNSIGNED_INT, 0);
    }
    const lp = this.p.line; g.useProgram(lp); g.uniformMatrix4fv(this.U(lp, 'vp'), false, vp); g.uniform1f(this.U(lp, 'exag'), o.exag); g.uniform1f(this.U(lp, 'lift'), .04 * Math.max(1, o.orbit.dist / 300));
    g.enable(g.BLEND); g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    for (const l of this.lines) { g.uniform4f(this.U(lp, 'col'), l.color[0], l.color[1], l.color[2], l.alpha); g.bindVertexArray(l.vao); g.drawArrays(g.LINES, 0, l.n); }
    // Box edges and radar masts
    g.uniform1f(this.U(lp, 'exag'), 1); g.uniform1f(this.U(lp, 'lift'), 0); g.uniform4f(this.U(lp, 'col'), .55, .6, .68, .55);
    const e: number[] = []; const seg = (a: V3, b: V3) => e.push(...a, ...b);
    for (const z of [0, top]) { seg([-H, -H, z], [H, -H, z]); seg([H, -H, z], [H, H, z]); seg([H, H, z], [-H, H, z]); seg([-H, H, z], [-H, -H, z]); }
    for (const [x, y] of [[-H, -H], [H, -H], [H, H], [-H, H]]) seg([x, y, 0], [x, y, top]);
    for (let k = 2; k * 1000 < (v?.h.ztop ?? 16000); k += 2) { const z = k * o.exag, t = km * .02; for (const [x, y] of [[-H, -H], [H, -H], [H, H], [-H, H]]) { seg([x, y, z], [x - Math.sign(x) * t, y, z]); seg([x, y, z], [x, y - Math.sign(y) * t, z]); } }
    this.drawDyn(lp, e, g.LINES);
    for (const l of o.levels ?? []) { const z = l.zKm * o.exag; if (z <= 0 || z >= top) continue; g.uniform4f(this.U(lp, 'col'), l.rgb[0], l.rgb[1], l.rgb[2], .9);
      const r: number[] = []; for (const [a, b] of [[[-H, -H], [H, -H]], [[H, -H], [H, H]], [[H, H], [-H, H]], [[-H, H], [-H, -H]]]) r.push(a[0], a[1], z, b[0], b[1], z); this.drawDyn(lp, r, g.LINES); }
    g.uniform4f(this.U(lp, 'col'), 1, 1, 1, .9); const m: number[] = []; for (const r of o.marks) m.push(r.x, r.y, r.zKm * o.exag, r.x, r.y, (r.zKm + 1.2) * o.exag); if (m.length) this.drawDyn(lp, m, g.LINES);
    g.disable(g.BLEND);
    // Slice planes
    if (v && this.volTex && o.slices.length) {
      const p = this.p.slice; g.useProgram(p); g.uniformMatrix4fv(this.U(p, 'vp'), false, vp); this.volUniforms(p, blo, bhi); g.uniform1f(this.U(p, 'clip'), v.h.field === 'REF' ? 5 : -1e9);
      for (const s of o.slices) {
        const q: V3[] = s.kind === 'z' ? [[-H, -H, s.at! * o.exag], [H, -H, s.at! * o.exag], [-H, H, s.at! * o.exag], [H, H, s.at! * o.exag]]
          : s.kind === 'x' ? [[s.at!, -H, 0], [s.at!, H, 0], [s.at!, -H, top], [s.at!, H, top]]
            : s.kind === 'y' ? [[-H, s.at!, 0], [H, s.at!, 0], [-H, s.at!, top], [H, s.at!, top]]
              : [[s.a![0], s.a![1], 0], [s.b![0], s.b![1], 0], [s.a![0], s.a![1], top], [s.b![0], s.b![1], top]];
        this.drawDyn(p, q.flat(), g.TRIANGLE_STRIP);
        g.useProgram(lp); g.uniform4f(this.U(lp, 'col'), 1, 1, 1, .7); this.drawDyn(lp, [...q[0], ...q[1], ...q[1], ...q[3], ...q[3], ...q[2], ...q[2], ...q[0]], g.LINES); g.useProgram(p);
      }
    }
    g.disable(g.DEPTH_TEST);
    // Composite: the opaque image, then the volume over it
    g.bindFramebuffer(g.FRAMEBUFFER, null); g.viewport(0, 0, w, h);
    const cp = this.p.copy; g.useProgram(cp); g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, this.col); g.uniform1i(this.U(cp, 'img'), 0); g.bindVertexArray(this.quad); g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    if (v && this.volTex && o.mode) {
      const p = this.p.vol; g.useProgram(p); this.volUniforms(p, blo, bhi);
      g.activeTexture(g.TEXTURE2); g.bindTexture(g.TEXTURE_2D, this.dep); g.uniform1i(this.U(p, 'depth'), 2);
      g.uniformMatrix4fv(this.U(p, 'inv'), false, inv); g.uniform2f(this.U(p, 'res'), w, h); g.uniform3f(this.U(p, 'texel'), ...this.texel);
      const cell = Math.min(km / v.h.n, v.h.ztop / 1000 / v.h.nz * o.exag);
      g.uniform1f(this.U(p, 'stepW'), cell * (o.fast ? 1.6 : .7)); g.uniform1f(this.U(p, 'kmPerW'), 1);
      const t = o.transfer; g.uniform1f(this.U(p, 'tlo'), t.lo); g.uniform1f(this.U(p, 'thi'), t.hi); g.uniform1f(this.U(p, 'opac'), t.opacity); g.uniform1i(this.U(p, 'ramp'), t.ramp === 'up' ? 0 : t.ramp === 'down' ? 1 : 2);
      g.uniform1i(this.U(p, 'mode'), o.mode); g.uniform1i(this.U(p, 'nIso'), Math.min(3, o.iso.length)); g.uniform1fv(this.U(p, 'iso'), [...o.iso, 0, 0, 0].slice(0, 3)); g.uniform1fv(this.U(p, 'isoA'), [...o.isoA, 0, 0, 0].slice(0, 3)); g.uniform1i(this.U(p, 'light'), o.light ? 1 : 0);
      g.enable(g.BLEND); g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA); g.bindVertexArray(this.quad); g.drawArrays(g.TRIANGLE_STRIP, 0, 4); g.disable(g.BLEND);
    }
    g.bindVertexArray(null);
    return vp;
  }
  private volUniforms(p: WebGLProgram, blo: V3, bhi: V3) {
    const g = this.g, v = this.vol!; g.uniform3f(this.U(p, 'blo'), ...blo); g.uniform3f(this.U(p, 'bhi'), ...bhi);
    g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_3D, this.volTex); g.uniform1i(this.U(p, 'vol'), 0);
    g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, this.lut); g.uniform1i(this.U(p, 'lut'), 1);
    g.uniform1f(this.U(p, 'vlo'), v.h.lo); g.uniform1f(this.U(p, 'vstep'), v.h.step); g.uniform1f(this.U(p, 'cmin'), this.cmin); g.uniform1f(this.U(p, 'cmax'), this.cmax);
  }
}
