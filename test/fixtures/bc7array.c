/*
 * bc7array - glCompressedTexImage3D and glGetStringi through wasmcart.h.
 *
 * Both are declared by include/wasmcart.h (it must compile with no local
 * declarations here: that is half of what this fixture checks).
 *
 * The cart uploads an 8x8, 2-layer BC7 (EXT_texture_compression_bptc)
 * GL_TEXTURE_2D_ARRAY a mip level at a time with glCompressedTexImage3D:
 *
 *   level 0   layer 0 solid red, layer 1 solid green
 *   levels 1-3 (4x4, 2x2, 1x1) every layer solid blue
 *
 * and draws four 32-pixel columns, the first three sampling one texel with
 * textureLod:
 *
 *   1  layer 0, level 0   red
 *   2  layer 1, level 0   green
 *   3  layer 1, level 1   blue
 *   4  white when glGetStringi(GL_EXTENSIONS, i) named every extension
 *      GL_NUM_EXTENSIONS counts and GL_EXT_texture_compression_bptc is among
 *      them, else black
 *
 * A texture missing any level is incomplete and samples black, so a skipped
 * or broken upload is visible in every column. t_skip_upload(1) before the
 * first frame skips the uploads (the test's control).
 *
 * bc7array_control.wasc is this cart built with -DCONTROL, for hosts that
 * cannot call t_skip_upload (wasmcart-native's shot tests): it skips the
 * uploads and enumerates GL_VENDOR instead of GL_EXTENSIONS, so columns 1-4
 * must all come out wrong.
 *
 * t_ext_count / t_ext_names / t_has_ext enumerate GL_EXTENSIONS with
 * glGetStringi, the way an engine checks for a compressed format.
 *
 * Rebuild (wasi-sdk; from the repo root):
 *   WASI_SDK=<wasi-sdk> sh test/fixtures/bc7array.build.sh
 */
#define WC_USE_GL
#include <stdint.h>
#include <string.h>
#include "wasmcart.h"

#define W 128
#define H 32
#define GL_COMPRESSED_RGBA_BPTC_UNORM_EXT 0x8E8C

static wc_info_t info;
static wc_pad_t pads[4];
static wc_time_t time_info;
static wc_host_info_t host_info;

#ifdef CONTROL
#define STRINGI_NAME GL_VENDOR
static int skip_upload = 1;
#else
#define STRINGI_NAME GL_EXTENSIONS
static int skip_upload;
#endif
static int ready;
static GLenum upload_error;
static GLuint tex, prog;
static int strings_ok;

__attribute__((export_name("wc_get_info")))
wc_info_t *wc_get_info(void) {
    info.version = WC_ABI_VERSION; info.width = W; info.height = H;
    info.input_ptr = (uint32_t)pads; info.time_ptr = (uint32_t)&time_info;
    info.host_info_ptr = (uint32_t)&host_info; info.gpu_api = 1;
    return &info;
}

__attribute__((export_name("wc_init"))) void wc_init(void) {}

__attribute__((export_name("t_skip_upload"))) void t_skip_upload(int skip) { skip_upload = skip; }
__attribute__((export_name("t_upload_error"))) int t_upload_error(void) { return (int)upload_error; }

/* GL_NUM_EXTENSIONS, as glGetIntegerv reports it. */
__attribute__((export_name("t_ext_count")))
int t_ext_count(void) {
    GLint n = 0;
    glGetIntegerv(GL_NUM_EXTENSIONS, &n);
    return n;
}

/* How many of glGetStringi(name, 0..count-1) are non-empty strings. */
__attribute__((export_name("t_ext_names")))
int t_ext_names(GLenum name, int count) {
    int ok = 0;
    for (int i = 0; i < count; i++) {
        const unsigned char *s = glGetStringi(name, (GLuint)i);
        if (s && s[0]) ok++;
    }
    return ok;
}

/* The pointer glGetStringi returns for one index (0 past the end). */
__attribute__((export_name("t_ext_at")))
uint32_t t_ext_at(GLenum name, int index) {
    return (uint32_t)glGetStringi(name, (GLuint)index);
}

/* 1 if want (a C string in cart memory) is among the GL_EXTENSIONS names. */
__attribute__((export_name("t_has_ext")))
int t_has_ext(const char *want) {
    int n = t_ext_count();
    for (int i = 0; i < n; i++) {
        const char *s = (const char *)glGetStringi(GL_EXTENSIONS, (GLuint)i);
        if (s && strcmp(s, want) == 0) return 1;
    }
    return 0;
}

/* A buffer the test writes an extension name into for t_has_ext. */
static char name_buf[128];
__attribute__((export_name("t_name_buf"))) char *t_name_buf(void) { return name_buf; }

/* BC7 mode 6 block of one colour: 7-bit endpoints equal, p-bits 1, every
 * index 0. A channel of 127 decodes to 255, of 0 to 1. */
static void put_bits(uint8_t *b, int *pos, uint32_t v, int n) {
    for (int i = 0; i < n; i++, (*pos)++)
        if ((v >> i) & 1) b[*pos >> 3] |= (uint8_t)(1u << (*pos & 7));
}
static void bc7_solid(uint8_t *b, int r, int g, int bl) {
    int pos = 0;
    memset(b, 0, 16);
    put_bits(b, &pos, 1u << 6, 7); /* mode 6 */
    put_bits(b, &pos, r, 7);  put_bits(b, &pos, r, 7);
    put_bits(b, &pos, g, 7);  put_bits(b, &pos, g, 7);
    put_bits(b, &pos, bl, 7); put_bits(b, &pos, bl, 7);
    put_bits(b, &pos, 127, 7); put_bits(b, &pos, 127, 7);
    put_bits(b, &pos, 1, 1);  put_bits(b, &pos, 1, 1);
}

/* level 0: 8x8 = 4 blocks per layer, 2 layers; levels 1-3: 1 block per layer */
static uint8_t level0[2 * 4 * 16];
static uint8_t levelN[2 * 1 * 16];

static GLuint compile(GLenum type, const char *src) {
    GLuint s = glCreateShader(type);
    glShaderSource(s, 1, &src, 0);
    glCompileShader(s);
    return s;
}

static void setup(void) {
    for (int i = 0; i < 4; i++) bc7_solid(level0 + i * 16, 127, 0, 0);
    for (int i = 4; i < 8; i++) bc7_solid(level0 + i * 16, 0, 127, 0);
    for (int i = 0; i < 2; i++) bc7_solid(levelN + i * 16, 0, 0, 127);

    glGenTextures(1, &tex);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D_ARRAY, tex);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST_MIPMAP_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    while (glGetError() != GL_NO_ERROR) {}
    if (!skip_upload) {
        glCompressedTexImage3D(GL_TEXTURE_2D_ARRAY, 0, GL_COMPRESSED_RGBA_BPTC_UNORM_EXT,
                               8, 8, 2, 0, (GLsizei)sizeof level0, level0);
        for (int level = 1, size = 4; level <= 3; level++, size >>= 1)
            glCompressedTexImage3D(GL_TEXTURE_2D_ARRAY, level, GL_COMPRESSED_RGBA_BPTC_UNORM_EXT,
                                   size, size, 2, 0, (GLsizei)sizeof levelN, levelN);
    }
    upload_error = glGetError();

    {
        int n = t_ext_count(), bptc = 0;
        int named = n > 0 && t_ext_names(STRINGI_NAME, n) == n;
        for (int i = 0; named && i < n; i++) {
            const char *s = (const char *)glGetStringi(STRINGI_NAME, (GLuint)i);
            if (strcmp(s, "GL_EXT_texture_compression_bptc") == 0) bptc = 1;
        }
        strings_ok = named && bptc;
    }

    static const char *vs =
        "#version 300 es\n"
        "void main() {\n"
        "  vec2 p = vec2((gl_VertexID & 1) == 1 ? 3.0 : -1.0, gl_VertexID >= 2 ? 3.0 : -1.0);\n"
        "  gl_Position = vec4(p, 0.0, 1.0);\n"
        "}\n";
    static const char *fs =
        "#version 300 es\n"
        "precision highp float;\n"
        "precision highp sampler2DArray;\n"
        "uniform sampler2DArray tex;\n"
        "uniform float stringsOk;\n"
        "out vec4 color;\n"
        "void main() {\n"
        "  float col = floor(gl_FragCoord.x / 32.0);\n"
        "  float layer = col < 1.0 ? 0.0 : 1.0;\n"
        "  float lod = col < 2.0 ? 0.0 : 1.0;\n"
        "  color = col >= 3.0 ? vec4(vec3(stringsOk), 1.0)\n"
        "                     : vec4(textureLod(tex, vec3(0.5, 0.5, layer), lod).rgb, 1.0);\n"
        "}\n";
    prog = glCreateProgram();
    glAttachShader(prog, compile(GL_VERTEX_SHADER, vs));
    glAttachShader(prog, compile(GL_FRAGMENT_SHADER, fs));
    glLinkProgram(prog);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "tex"), 0);
    glUniform1f(glGetUniformLocation(prog, "stringsOk"), strings_ok ? 1.0f : 0.0f);
}

__attribute__((export_name("wc_render")))
void wc_render(void) {
    if (!ready) { setup(); ready = 1; }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glViewport(0, 0, W, H);
    glClearColor(1.0f, 0.0f, 1.0f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glUseProgram(prog);
    glBindTexture(GL_TEXTURE_2D_ARRAY, tex);
    glDrawArrays(GL_TRIANGLES, 0, 3);
}
