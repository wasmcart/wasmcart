/* Host-info preferred_quality (SPEC.md, "wc_host_info_t").
 *
 * Built twice by hostquality.build.sh:
 *   hostquality.wasc        sets WC_FLAG_HOST_QUALITY; wc_init copies
 *                           host_info.preferred_quality into a debug field
 *   hostquality_legacy.wasc a cart from before the field: a 24-byte host-info
 *                           struct (WC_FLAG_HOST_THREADS only) with a sentinel
 *                           word right after it, so the host must leave the
 *                           sentinel alone
 */
#include "wasmcart.h"
#include "wc_cart.h"

#define WIDTH 64
#define HEIGHT 64

static uint32_t framebuffer[WIDTH * HEIGHT];
static wc_pad_t pads[4];
static wc_time_t time_info;
static wc_info_t info;

#ifdef LEGACY
/* the host-info struct as wasmcart.h defined it before preferred_quality, and
 * the cart's own memory right after it */
static struct { uint32_t host_info[6]; uint32_t sentinel; } mem = { { 0 }, 0x5e771e15u };
#define HOST_INFO_PTR ((uint32_t)mem.host_info)
#define FLAGS (WC_FLAG_DEBUG | WC_FLAG_HOST_THREADS)
#else
static wc_host_info_t host_info;
#define HOST_INFO_PTR ((uint32_t)&host_info)
#define FLAGS (WC_FLAG_DEBUG | WC_FLAG_HOST_THREADS | WC_FLAG_HOST_QUALITY)
#endif


static uint32_t quality_at_init, sentinel_at_init;

WC_DEBUG_FIELDS(
    WC_DBG("quality", quality_at_init, WC_DBG_U32),
    WC_DBG("sentinel", sentinel_at_init, WC_DBG_U32)
)

__attribute__((export_name("wc_get_info")))
wc_info_t* wc_get_info(void) {
    info.version = WC_ABI_VERSION;
    info.width = WIDTH;
    info.height = HEIGHT;
    info.fb_ptr = (uint32_t)framebuffer;
    info.input_ptr = (uint32_t)pads;
    info.time_ptr = (uint32_t)&time_info;
    info.host_info_ptr = HOST_INFO_PTR;
    info.flags = FLAGS;
    return &info;
}

__attribute__((export_name("wc_init")))
void wc_init(void) {
#ifdef LEGACY
    sentinel_at_init = mem.sentinel;
#else
    quality_at_init = host_info.preferred_quality;
#endif
}

__attribute__((export_name("wc_render")))
void wc_render(void) {}
