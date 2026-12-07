/*
 * wgpugetters - WebGPU fixture: the getters a cart asks of objects it made
 * (a buffer's size, usage and map state, a texture's size and format, a
 * query set's count), on objects made and used in every way a frame uses
 * them: written with wgpuQueueWriteBuffer, bound with setVertexBuffer /
 * setIndexBuffer / setBindGroup in a pass and in a render bundle, drawn
 * indirectly, mapped at creation, released and made again at the same size.
 * A host whose object table misses an object (a getter reads an undefined
 * object) throws out of wc_render; one whose answers differ from what the
 * cart asked for sets a bit in get.bad.
 *
 * Debug state (WC_FLAG_DEBUG):
 *   get.frames   frames rendered (each runs every getter)
 *   get.bad      bit set per getter whose answer was wrong (0 expected)
 *   get.size     the last vertex buffer size read (bytes)
 *   get.errors   validation errors caught around every frame (0 expected)
 *   get.stale    written nonzero by a test: the next frame asks the size of a
 *                buffer it released (a cart bug a host must name, not hide)
 *
 * Build: as wgputex.c (emcc + the pinned emdawnwebgpu port), name wgpugetters.
 */
#include <stdlib.h>
#include <string.h>
#include <webgpu/webgpu.h>
#include "wasmcart.h"
#include "wc_cart.h"

#define W 32
#define H 32

static wc_info_t info;
static wc_pad_t pads[4];
static wc_time_t time_info;
static wc_host_info_t host_info;

static WGPUDevice device;
static WGPUQueue queue;
static WGPUSurface surface;
static WGPUTextureFormat format;
static WGPURenderPipeline pipe;
static WGPUBuffer vbuf, ibuf, ubuf, indirect;
static WGPUBindGroupLayout bgl;
static WGPUBindGroup group;
static WGPUTexture tex;
static WGPUQuerySet qset;

static uint32_t get_frames, get_bad, get_size, get_errors, get_stale;
static WGPUBuffer released;
WC_DEBUG_FIELDS(
    WC_DBG("get.frames", get_frames, WC_DBG_U32),
    WC_DBG("get.bad", get_bad, WC_DBG_U32),
    WC_DBG("get.size", get_size, WC_DBG_U32),
    WC_DBG("get.errors", get_errors, WC_DBG_U32),
    WC_DBG("get.stale", get_stale, WC_DBG_U32)
)

__attribute__((export_name("wc_get_info")))
wc_info_t *wc_get_info(void) {
    info.version = WC_ABI_VERSION;
    info.width = W;
    info.height = H;
    info.gpu_api = 2;
    info.flags = WC_FLAG_DEBUG;
    info.input_ptr = (uint32_t)pads;
    info.time_ptr = (uint32_t)&time_info;
    info.host_info_ptr = (uint32_t)&host_info;
    return &info;
}

static WGPUStringView sv(const char *s) { WGPUStringView v = { s, strlen(s) }; return v; }

static void on_pop(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView msg, void *a, void *b) {
    if (status == WGPUPopErrorScopeStatus_Success && type != WGPUErrorType_NoError) get_errors++;
}

static WGPUBuffer buffer(uint64_t size, WGPUBufferUsage usage, int mapped) {
    WGPUBufferDescriptor bd = { .usage = usage, .size = size, .mappedAtCreation = mapped };
    return wgpuDeviceCreateBuffer(device, &bd);
}

static void check(int bit, int ok) { if (!ok) get_bad |= 1u << bit; }

__attribute__((export_name("wc_init")))
void wc_init(void) {
    device = emscripten_webgpu_get_device();
    queue = wgpuDeviceGetQueue(device);

    WGPUInstance instance = wgpuCreateInstance(NULL);
    WGPUEmscriptenSurfaceSourceCanvasHTMLSelector canvas = {
        .chain = { .sType = WGPUSType_EmscriptenSurfaceSourceCanvasHTMLSelector }, .selector = sv("#canvas") };
    WGPUSurfaceDescriptor sd = { .nextInChain = &canvas.chain };
    surface = wgpuInstanceCreateSurface(instance, &sd);
    WGPUSurfaceCapabilities caps = { 0 };
    wgpuSurfaceGetCapabilities(surface, NULL, &caps);
    format = caps.formats[0];
    WGPUSurfaceConfiguration cfg = { .device = device, .format = format, .usage = WGPUTextureUsage_RenderAttachment,
        .width = W, .height = H, .alphaMode = WGPUCompositeAlphaMode_Opaque, .presentMode = WGPUPresentMode_Fifo };
    wgpuSurfaceConfigure(surface, &cfg);

    WGPUShaderSourceWGSL wgsl = { .chain = { .sType = WGPUSType_ShaderSourceWGSL }, .code = sv(
        "@group(0) @binding(0) var<uniform> u: vec4f;\n"
        "@vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f { return vec4f(p, 0.0, 1.0); }\n"
        "@fragment fn fs() -> @location(0) vec4f { return u; }\n") };
    WGPUShaderModuleDescriptor smd = { .nextInChain = &wgsl.chain };
    WGPUShaderModule sm = wgpuDeviceCreateShaderModule(device, &smd);
    WGPUBindGroupLayoutEntry le = { .binding = 0, .visibility = WGPUShaderStage_Fragment,
        .buffer = { .type = WGPUBufferBindingType_Uniform, .minBindingSize = 16 } };
    WGPUBindGroupLayoutDescriptor bld = { .entryCount = 1, .entries = &le };
    bgl = wgpuDeviceCreateBindGroupLayout(device, &bld);
    WGPUPipelineLayoutDescriptor pld = { .bindGroupLayoutCount = 1, .bindGroupLayouts = &bgl };
    WGPUPipelineLayout layout = wgpuDeviceCreatePipelineLayout(device, &pld);
    WGPUVertexAttribute attr = { .format = WGPUVertexFormat_Float32x2, .offset = 0, .shaderLocation = 0 };
    WGPUVertexBufferLayout vbl = { .stepMode = WGPUVertexStepMode_Vertex, .arrayStride = 8, .attributeCount = 1, .attributes = &attr };
    WGPUColorTargetState target = { .format = format, .writeMask = WGPUColorWriteMask_All };
    WGPUFragmentState fs = { .module = sm, .entryPoint = sv("fs"), .targetCount = 1, .targets = &target };
    WGPURenderPipelineDescriptor pd = { .layout = layout,
        .vertex = { .module = sm, .entryPoint = sv("vs"), .bufferCount = 1, .buffers = &vbl },
        .primitive = { .topology = WGPUPrimitiveTopology_TriangleList },
        .multisample = { .count = 1, .mask = 0xFFFFFFFF }, .fragment = &fs };
    pipe = wgpuDeviceCreateRenderPipeline(device, &pd);
    wgpuShaderModuleRelease(sm);
    wgpuPipelineLayoutRelease(layout);

    /* a vertex buffer mapped at creation, filled and unmapped */
    vbuf = buffer(24, WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst, 1);
    float tri[6] = { -1, -1, 3, -1, -1, 3 };
    memcpy(wgpuBufferGetMappedRange(vbuf, 0, 24), tri, 24);
    wgpuBufferUnmap(vbuf);
    ibuf = buffer(8, WGPUBufferUsage_Index | WGPUBufferUsage_CopyDst, 0);
    uint16_t idx[4] = { 0, 1, 2, 0 };
    wgpuQueueWriteBuffer(queue, ibuf, 0, idx, 8);
    ubuf = buffer(16, WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst, 0);
    indirect = buffer(20, WGPUBufferUsage_Indirect | WGPUBufferUsage_CopyDst, 0);
    uint32_t args[5] = { 3, 1, 0, 0, 0 };
    wgpuQueueWriteBuffer(queue, indirect, 0, args, 20);
    WGPUBindGroupEntry be = { .binding = 0, .buffer = ubuf, .size = 16 };
    WGPUBindGroupDescriptor bgd = { .layout = bgl, .entryCount = 1, .entries = &be };
    group = wgpuDeviceCreateBindGroup(device, &bgd);
    WGPUTextureDescriptor td = { .usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst,
        .dimension = WGPUTextureDimension_2D, .size = { 12, 6, 1 }, .format = WGPUTextureFormat_RGBA8Unorm,
        .mipLevelCount = 2, .sampleCount = 1 };
    tex = wgpuDeviceCreateTexture(device, &td);
    WGPUQuerySetDescriptor qd = { .type = WGPUQueryType_Occlusion, .count = 3 };
    qset = wgpuDeviceCreateQuerySet(device, &qd);
    released = buffer(32, WGPUBufferUsage_Vertex, 0);
    wgpuBufferRelease(released);
}

static void getters(void) {
    check(0, wgpuBufferGetSize(vbuf) == 24);
    check(1, wgpuBufferGetUsage(vbuf) == (WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst));
    check(2, wgpuBufferGetSize(ibuf) == 8);
    check(3, wgpuBufferGetSize(ubuf) == 16);
    check(4, wgpuBufferGetSize(indirect) == 20);
    check(5, wgpuBufferGetMapState(vbuf) == WGPUBufferMapState_Unmapped);
    check(6, wgpuTextureGetWidth(tex) == 12 && wgpuTextureGetHeight(tex) == 6);
    check(7, wgpuTextureGetFormat(tex) == WGPUTextureFormat_RGBA8Unorm && wgpuTextureGetMipLevelCount(tex) == 2);
    check(8, wgpuTextureGetDepthOrArrayLayers(tex) == 1 && wgpuTextureGetSampleCount(tex) == 1);
    check(9, wgpuQuerySetGetCount(qset) == 3 && wgpuQuerySetGetType(qset) == WGPUQueryType_Occlusion);
    get_size = (uint32_t)wgpuBufferGetSize(vbuf);
}

__attribute__((export_name("wc_render")))
void wc_render(void) {
    get_frames++;
    if (get_stale) get_size = (uint32_t)wgpuBufferGetSize(released);
    wgpuDevicePushErrorScope(device, WGPUErrorFilter_Validation);
    getters();
    float col[4] = { 0.25f, 0.5f, 0.75f, 1 };
    wgpuQueueWriteBuffer(queue, ubuf, 0, col, 16);

    /* a buffer let go and made again at the same size each frame (the address may be reused) */
    WGPUBuffer scratch = buffer(64 + get_frames % 3 * 16, WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst, 0);
    wgpuQueueWriteBuffer(queue, scratch, 0, &col, 16);
    check(10, wgpuBufferGetSize(scratch) == 64 + get_frames % 3 * 16);

    WGPURenderBundleEncoderDescriptor rbd = { .colorFormatCount = 1, .colorFormats = &format, .sampleCount = 1 };
    WGPURenderBundleEncoder rbe = wgpuDeviceCreateRenderBundleEncoder(device, &rbd);
    wgpuRenderBundleEncoderSetPipeline(rbe, pipe);
    wgpuRenderBundleEncoderSetBindGroup(rbe, 0, group, 0, NULL);
    wgpuRenderBundleEncoderSetVertexBuffer(rbe, 0, vbuf, 0, WGPU_WHOLE_SIZE);
    wgpuRenderBundleEncoderSetIndexBuffer(rbe, ibuf, WGPUIndexFormat_Uint16, 0, WGPU_WHOLE_SIZE);
    wgpuRenderBundleEncoderDrawIndexed(rbe, 3, 1, 0, 0, 0);
    WGPURenderBundle bundle = wgpuRenderBundleEncoderFinish(rbe, NULL);
    wgpuRenderBundleEncoderRelease(rbe);

    WGPUSurfaceTexture st;
    wgpuSurfaceGetCurrentTexture(surface, &st);
    WGPUTextureView view = wgpuTextureCreateView(st.texture, NULL);
    check(11, wgpuTextureGetWidth(st.texture) == W);
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(device, NULL);
    WGPURenderPassColorAttachment ca = { .view = view, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED,
        .loadOp = WGPULoadOp_Clear, .storeOp = WGPUStoreOp_Store, .clearValue = { 0, 0, 0, 1 } };
    WGPURenderPassDescriptor rpd = { .colorAttachmentCount = 1, .colorAttachments = &ca };
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(enc, &rpd);
    wgpuRenderPassEncoderSetPipeline(pass, pipe);
    wgpuRenderPassEncoderSetBindGroup(pass, 0, group, 0, NULL);
    wgpuRenderPassEncoderSetVertexBuffer(pass, 0, vbuf, 0, WGPU_WHOLE_SIZE);
    wgpuRenderPassEncoderSetIndexBuffer(pass, ibuf, WGPUIndexFormat_Uint16, 0, WGPU_WHOLE_SIZE);
    wgpuRenderPassEncoderDrawIndirect(pass, indirect, 0);
    wgpuRenderPassEncoderExecuteBundles(pass, 1, &bundle);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    WGPUCommandBuffer cb = wgpuCommandEncoderFinish(enc, NULL);
    wgpuQueueSubmit(queue, 1, &cb);
    wgpuCommandBufferRelease(cb);
    wgpuCommandEncoderRelease(enc);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(st.texture);
    wgpuRenderBundleRelease(bundle);
    wgpuBufferRelease(scratch);

    getters();
    WGPUPopErrorScopeCallbackInfo pop = { .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_pop };
    wgpuDevicePopErrorScope(device, pop);
}
