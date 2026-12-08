# wasmcart GL Surface Specification

## Overview

The wasmcart GL surface is **WebGL2 / OpenGL ES 3.0**. This is the same on all hosts:
browser, Node.js, wasmcart-native, and RetroArch (libretro).

The host reports `GL_VERSION = "OpenGL ES 3.0 wasmcart"` regardless of the actual
driver. Real driver extensions pass through for engines that need them (e.g., Godot
texture format detection).

## Host Wiring: Detection + the glBackend Factory

A cart **is** a GL cart iff its wasm import section imports from the `"gl"`
module — readable *before* instantiation (`WebAssembly.Module.imports()`),
which is the whole trick: a launcher never needs to know what it's loading.
The cart's `gpu_api` field (`wc_info_t`, u32 index 16) confirms the
declaration after `wc_get_info` and is authoritative for `usesGL`. A manifest
field never gates GL.

`load(..., { glBackend })` accepts either a WebGL2-compatible context or a
**factory** (sync or async) that CartHost invokes exactly once, only when the
import scan says GL. Contract:

- Factory never runs for a 2D cart.
- Factory returning nothing for a GL cart → **load error** (no silent stub).
- No `glBackend` at all → the host supplies its own context.
  `CartHostWeb` creates an offscreen (or detached-canvas) WebGL2 context;
  `CartHost` on Node creates its own via `webgl-node` and errors only when
  that genuinely fails (broken install, no GL driver). GL imports are **never** stubbed — a stubbed GL cart reports a
  successful load and renders black, which is undetectable from the cart's
  side. `usesGL` reports true (from `gpu_api`), which is what launchers key
  "this needs a GL window/context" off.
- Contexts can be **offscreen** (headless harnesses `readPixels` the results)
  or window-bound (`npx wasmcart` creates the SDL `opengl:true` window inside
  its factory; `--gl` merely forces that up front).

## Shader Requirements

All shaders MUST use one of:
- `#version 100` (GLES 2.0 - works everywhere)
- `#version 300 es` (GLES 3.0 / WebGL2 - recommended)

Desktop GL version strings (`#version 110`, `#version 120`, `#version 330 core`)
are NOT supported. The host does NOT translate shaders.

## Texture Formats

The host translates legacy/unsized formats to ES 3.0 equivalents:

| Legacy Format | ES 3.0 Internal Format | ES 3.0 Format |
|--------------|----------------------|--------------|
| `GL_LUMINANCE` | `GL_R8` | `GL_RED` |
| `GL_LUMINANCE_ALPHA` | `GL_RG8` | `GL_RG` |
| `GL_ALPHA` | `GL_R8` | `GL_RED` |
| `GL_RGB` (ubyte) | `GL_RGB8` | `GL_RGB` |
| `GL_RGBA` (ubyte) | `GL_RGBA8` | `GL_RGBA` |

Carts SHOULD use sized internal formats (`GL_RGBA8`, `GL_R8`, etc.) directly.
The host fixup exists for compatibility with legacy GL code.

## Compressed Textures

`glCompressedTexImage2D` and `glCompressedTexImage3D` upload block-compressed
levels: `imageSize` bytes read from cart memory at `data`. For a
`GL_TEXTURE_2D_ARRAY` (or `GL_TEXTURE_3D`) level the bytes are every
layer's blocks one after another, and each mip level is its own call:

```c
// a BC7 layer array, level by level (EXT_texture_compression_bptc)
for (int level = 0; level < levels; level++)
    glCompressedTexImage3D(GL_TEXTURE_2D_ARRAY, level, 0x8E8C /* GL_COMPRESSED_RGBA_BPTC_UNORM_EXT */,
                           w >> level, h >> level, layers, 0, size[level], data[level]);
```

A format is usable when its extension is listed (below). A null `data`
allocates the level without contents. A format the GPU does not take sets
`GL_INVALID_ENUM` through `glGetError`, as on any GLES 3.0 driver.

## Porting GL 1.x Games

Games written for OpenGL 1.x (fixed-function pipeline) need a renderer rewrite
to target ES 3.0. There are two approaches:

### 1. Purpose-built gl_compat (recommended)

Write a small translation layer (~500-1000 lines) that replaces GL 1.x calls
with ES 3.0 shader-based equivalents. This is compiled into the cart.

Example: `chromium_bsu/gl_compat.cpp` - batch renderer with `#version 300 es`
shaders. Handles glBegin/glEnd, matrix stack, texture state, blending.

Advantages:
- No external dependencies
- Small binary size
- Only translates what the game actually uses
- Full ES 3.0 compliance

### 2. gl4es (legacy compatibility)

Use [ptitSeb/gl4es](https://github.com/ptitSeb/gl4es) to translate GL 1.x → GLES 2.0.
gl4es is compiled to WASM as a static library and linked into the cart.

Current gl4es carts: Neverball, Neverputt, Extreme Tux Racer.

Limitations:
- gl4es only targets GLES 2.0, not ES 3.0
- Requires host-side format fixup and extension injection
- Large dependency (~150K lines)
- Shader version issues on Core 3.3 contexts (RetroArch desktop)

gl4es patches required for wasmcart:
- `hardext.c`: disable `#version 120` detection, force `esversion = 3`
- Build with `NO_LOADER=ON`, `NOEGL=ON`, `STATICLIB=ON`

### Games that DON'T need translation

Games with native GLES 2.0/3.0 renderers work on all hosts with zero translation:
- Godot 4.x (GLES3 Compatibility renderer)
- ioquake3 renderergl2 (GLES2/3 path)
- GZDoom (GLES2 renderer)
- Any Emscripten/WebGL2 game
- SDL2 games using GLES backend

## FBO Redirect

The host intercepts `glBindFramebuffer(GL_FRAMEBUFFER, 0)` and redirects to an
internal FBO with depth24+stencil8 attachments. This FBO is then blitted to the
display surface (EGL window, RetroArch hw_render FBO, or canvas backbuffer).

Carts should bind FBO 0 when they want to render to the "screen". The host
handles the actual presentation.

## VAO Handling

On GLES 3.0, VAO 0 is the default VAO. On Core 3.3 (desktop libretro
frontends), VAO 0 is invalid, so NATIVE hosts running on a Core context
create an isolated cart VAO, redirect `glBindVertexArray(0)` to it, and bind
it at frame start for carts that don't use VAOs at all (gl4es). The reference
JS hosts run true GLES/WebGL2 semantics: id 0 binds the default VAO
(`bindVertexArray(null)`), no redirect. Carts should not rely on either
behavior — bind your own VAO.

## Extension Passthrough

`glGetString(GL_EXTENSIONS)` returns real driver extensions, and
`glGetStringi(GL_EXTENSIONS, i)` names them one at a time for `i` from 0 to
`GL_NUM_EXTENSIONS - 1` (`glGetIntegerv`), the GLES 3.0 way to check for one:

```c
GLint n = 0;
glGetIntegerv(GL_NUM_EXTENSIONS, &n);
for (GLint i = 0; i < n; i++)
    if (!strcmp((const char*)glGetStringi(GL_EXTENSIONS, i), "GL_EXT_texture_compression_bptc")) bptc = 1;
```

Both strings live in the cart's heap (SPEC.md, "Cart memory the host writes").
A compressed texture format is listed only where the GPU takes it: the JS
host enables each WebGL compressed texture extension the context returns from
`getExtension` and lists it under the GLES names carts check
(`EXT_texture_compression_bptc` as `GL_EXT_texture_compression_bptc`,
`WEBGL_compressed_texture_s3tc` as `GL_EXT_texture_compression_s3tc` and
`GL_EXT_texture_compression_dxt1`, `EXT_texture_compression_rgtc` as
`GL_EXT_texture_compression_rgtc`, `WEBGL_compressed_texture_s3tc_srgb` as
`GL_EXT_texture_compression_s3tc_srgb`, `WEBGL_compressed_texture_astc` as
`GL_KHR_texture_compression_astc_ldr`, plus the WebGL name and `GL_` + it);
under Node, webgl-node answers `getExtension` from the native context's own
extensions. Before wasmcart 0.45.0 it listed BPTC, S3TC and RGTC whatever the
GPU had. ETC2 is core in GLES 3.0 and needs no extension on the native hosts;
in a browser it is `WEBGL_compressed_texture_etc`.

Six names are always listed by the JS host, whatever the context reports: `GL_OES_packed_depth_stencil` and
`GL_OES_texture_npot` (core in WebGL2), and `GL_EXT_texture_filter_anisotropic`, `GL_OES_texture_float_linear`,
`GL_EXT_color_buffer_float` and `GL_EXT_float_blend`. The host enables the last four where the context has them, but
webgl-node (the JS host under Node, and the native GL hosts built on it) does not report `EXT_float_blend` though its
contexts blend float targets, and engines find float blending by that name in the extension string: listing these only
where the context reports them would turn float blending off under Node. A cart that must be sure of one of them checks
by trying it (a float target blended, a draw read back), as for any feature a host may not report.
On Core 3.3 contexts,
the host also injects GLES-equivalent extension names (`GL_OES_*`, `GL_EXT_*`)
so GLES-targeting code (like gl4es) can detect features.

`GL_SHADING_LANGUAGE_VERSION` is synthesized like `GL_VERSION`: the
reference hosts report `OpenGL ES GLSL ES 1.00` regardless of the real
driver, so carts get a stable GLES identity rather than a way to sniff the
underlying context.

## Buffer Orphaning

NATIVE hosts may apply buffer orphaning on `glBufferSubData` with offset 0
(`glBufferData(target, size, NULL, GL_STREAM_DRAW)` first) to avoid GPU sync
stalls on mobile drivers (Mali, Adreno). The reference JS hosts pass
`bufferSubData` through untouched. Either way it is transparent to the cart;
carts that care about streaming performance should orphan their own buffers.
