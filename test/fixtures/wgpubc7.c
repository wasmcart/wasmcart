/*
 * wgpubc7 - a BC7 texture on the host's WebGPU device (SPEC.md, "The host
 * owns the GPU": the device carries texture-compression-bc where the adapter
 * has it).
 *
 *   wc_init   reads wgpuDeviceHasFeature(host device, TextureCompressionBC)
 *             (bc.host). Where it is 1, uploads one BC7 block (mode 6, one
 *             colour: 255, 129, 65) as a 4x4 bc7-rgba-unorm texture with
 *             wgpuQueueWriteTexture, and builds a pipeline that samples it
 *             over the whole frame. Then asks for an adapter and a device
 *             with requiredFeatures = { TextureCompressionBC } through
 *             wgpuInstanceRequestAdapter / wgpuAdapterRequestDevice: a host
 *             whose device has BC hands that device back, one whose device
 *             lacks it makes a second device (the test counts adapters).
 *   frame     draws the sampled texture (where bc.host is 1), else clears to
 *             black.
 *
 * Debug state (WC_FLAG_DEBUG):
 *   bc.host     1 when the host device has texture-compression-bc
 *   bc.request  1 the BC device request was granted, 2 refused (0 = pending)
 *   bc.errors   validation errors caught by the error scope around wc_init
 *               and the first frame
 *   bc.frames   frames rendered
 *
 * Build: as wgputex.c (emcc + the pinned emdawnwebgpu port), name wgpubc7.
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
static WGPUBindGroup bind;

static uint32_t bc_host, bc_request, bc_errors, bc_frames;
WC_DEBUG_FIELDS(
    WC_DBG("bc.host", bc_host, WC_DBG_U32),
    WC_DBG("bc.request", bc_request, WC_DBG_U32),
    WC_DBG("bc.errors", bc_errors, WC_DBG_U32),
    WC_DBG("bc.frames", bc_frames, WC_DBG_U32)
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
    if (status == WGPUPopErrorScopeStatus_Success && type != WGPUErrorType_NoError) bc_errors++;
}

/* BC7 mode 6 block of one colour: 7-bit endpoints equal, p-bits 1, every
 * index 0. A 7-bit channel c decodes to (c << 1) | 1. */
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

static const char *SHADER =
    "@group(0) @binding(0) var tex: texture_2d<f32>;\n"
    "@group(0) @binding(1) var smp: sampler;\n"
    "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n"
    "  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));\n"
    "  return vec4f(p[i], 0.0, 1.0);\n"
    "}\n"
    "@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {\n"
    "  return textureSampleLevel(tex, smp, vec2f(0.5, 0.5), 0.0);\n"
    "}\n";

static void build_bc7(void) {
    WGPUTextureDescriptor td = { .usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst,
        .dimension = WGPUTextureDimension_2D, .size = { 4, 4, 1 }, .format = WGPUTextureFormat_BC7RGBAUnorm,
        .mipLevelCount = 1, .sampleCount = 1 };
    WGPUTexture tex = wgpuDeviceCreateTexture(device, &td);
    uint8_t block[16];
    bc7_solid(block, 127, 64, 32); /* 255, 129, 65 */
    WGPUTexelCopyTextureInfo dst = { .texture = tex, .mipLevel = 0, .aspect = WGPUTextureAspect_All };
    WGPUTexelCopyBufferLayout layout = { .offset = 0, .bytesPerRow = 16, .rowsPerImage = 4 };
    WGPUExtent3D size = { 4, 4, 1 };
    wgpuQueueWriteTexture(queue, &dst, block, sizeof block, &layout, &size);

    WGPUShaderSourceWGSL wgsl = { .chain = { .sType = WGPUSType_ShaderSourceWGSL }, .code = sv(SHADER) };
    WGPUShaderModuleDescriptor smd = { .nextInChain = &wgsl.chain };
    WGPUShaderModule sm = wgpuDeviceCreateShaderModule(device, &smd);
    WGPUColorTargetState target = { .format = format, .writeMask = WGPUColorWriteMask_All };
    WGPUFragmentState fs = { .module = sm, .entryPoint = sv("fs"), .targetCount = 1, .targets = &target };
    WGPURenderPipelineDescriptor pd = { .vertex = { .module = sm, .entryPoint = sv("vs") },
        .primitive = { .topology = WGPUPrimitiveTopology_TriangleList },
        .multisample = { .count = 1, .mask = 0xFFFFFFFF }, .fragment = &fs };
    pipe = wgpuDeviceCreateRenderPipeline(device, &pd);

    WGPUSamplerDescriptor sd = { .addressModeU = WGPUAddressMode_ClampToEdge, .addressModeV = WGPUAddressMode_ClampToEdge,
        .addressModeW = WGPUAddressMode_ClampToEdge, .magFilter = WGPUFilterMode_Nearest, .minFilter = WGPUFilterMode_Nearest,
        .mipmapFilter = WGPUMipmapFilterMode_Nearest, .lodMinClamp = 0, .lodMaxClamp = 32, .maxAnisotropy = 1 };
    WGPUSampler smp = wgpuDeviceCreateSampler(device, &sd);
    WGPUTextureView view = wgpuTextureCreateView(tex, NULL);
    WGPUBindGroupEntry be[2] = { { .binding = 0, .textureView = view }, { .binding = 1, .sampler = smp } };
    WGPUBindGroupDescriptor bgd = { .layout = wgpuRenderPipelineGetBindGroupLayout(pipe, 0), .entryCount = 2, .entries = be };
    bind = wgpuDeviceCreateBindGroup(device, &bgd);
    wgpuSamplerRelease(smp);
    wgpuTextureViewRelease(view);
    wgpuShaderModuleRelease(sm);
}

static void on_device(WGPURequestDeviceStatus status, WGPUDevice dev, WGPUStringView msg, void *a, void *b) {
    bc_request = status == WGPURequestDeviceStatus_Success ? 1 : 2;
}
static void on_adapter(WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView msg, void *a, void *b) {
    if (status != WGPURequestAdapterStatus_Success) { bc_request = 2; return; }
    WGPUFeatureName want = WGPUFeatureName_TextureCompressionBC;
    WGPUDeviceDescriptor dd = { .requiredFeatureCount = 1, .requiredFeatures = &want };
    WGPURequestDeviceCallbackInfo ci = { .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_device };
    wgpuAdapterRequestDevice(adapter, &dd, ci);
}

__attribute__((export_name("wc_init")))
void wc_init(void) {
    device = emscripten_webgpu_get_device();
    queue = wgpuDeviceGetQueue(device);
    wgpuDevicePushErrorScope(device, WGPUErrorFilter_Validation);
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

    bc_host = wgpuDeviceHasFeature(device, WGPUFeatureName_TextureCompressionBC) ? 1 : 0;
    if (bc_host) build_bc7();

    WGPURequestAdapterCallbackInfo ci = { .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_adapter };
    wgpuInstanceRequestAdapter(instance, NULL, ci);
}

__attribute__((export_name("wc_render")))
void wc_render(void) {
    bc_frames++;
    WGPUSurfaceTexture st = { 0 };
    wgpuSurfaceGetCurrentTexture(surface, &st);
    WGPUTextureView view = wgpuTextureCreateView(st.texture, NULL);
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(device, NULL);
    WGPURenderPassColorAttachment att = { .view = view, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED,
        .loadOp = WGPULoadOp_Clear, .storeOp = WGPUStoreOp_Store, .clearValue = { 0, 0, 0, 1 } };
    WGPURenderPassDescriptor rpd = { .colorAttachmentCount = 1, .colorAttachments = &att };
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(enc, &rpd);
    if (bc_host) {
        wgpuRenderPassEncoderSetPipeline(pass, pipe);
        wgpuRenderPassEncoderSetBindGroup(pass, 0, bind, 0, NULL);
        wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    }
    wgpuRenderPassEncoderEnd(pass);
    WGPUCommandBuffer cb = wgpuCommandEncoderFinish(enc, NULL);
    wgpuQueueSubmit(queue, 1, &cb);
    if (bc_frames == 1) {
        WGPUPopErrorScopeCallbackInfo pci = { .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_pop };
        wgpuDevicePopErrorScope(device, pci);
    }
    wgpuCommandBufferRelease(cb);
    wgpuRenderPassEncoderRelease(pass);
    wgpuCommandEncoderRelease(enc);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(st.texture);
}
