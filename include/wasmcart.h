#ifndef WASMCART_H
#define WASMCART_H

#include <stdint.h>

/* wc_alloc / wc_free - the allocator a host writes into your cart through.
 *
 * Some host calls hand your cart bytes at an address the host has to pick:
 * glGetString / glGetStringi / glMapBufferRange return pointers, the WebGPU
 * glue passes adapter info, mapped ranges and error messages, and text and
 * network payloads arrive as (ptr, len). The host owns none of your memory,
 * so it asks your cart to allocate, through two optional exports:
 *
 *     void *wc_alloc(size_t size, size_t align);   // NULL on failure
 *     void  wc_free(void *ptr);
 *
 * A C/C++ cart that includes wasmcart.h defines and exports both (over aligned_alloc/free), for Emscripten
 * and wasi-sdk alike. You never call them yourself.
 *
 * - They are WEAK: define your own wc_alloc/wc_free (exported under those
 *   names) and yours win.
 * - Define WASMCART_NO_ALLOC before including wasmcart.h to leave them out
 *   (a cart with no libc, or one that exports its own).
 * - They are only emitted when <stdlib.h> exists, so a -nostdlib cart with no
 *   sysroot still compiles; such a cart exports its own if it needs them.
 * - They must be thread-safe in a threaded cart: aligned_alloc is.
 * - In a WebGPU cart, the cart's own webgpu.cpp releases some of these blocks
 *   with free(), so wc_alloc must return memory free() accepts. This one does.
 *
 * See SPEC.md, "Cart memory the host writes". */
#if defined(__wasm__) && !defined(WASMCART_NO_ALLOC) && defined(__has_include)
#if __has_include(<stdlib.h>)
#include <stdlib.h>

#ifdef __cplusplus
extern "C" {
#endif

__attribute__((weak, used, export_name("wc_alloc")))
void *wc_alloc(size_t size, size_t align) {
    if (align < sizeof(void *)) align = sizeof(void *);
    if (align & (align - 1)) return 0;         /* not a power of two */
    if (size > (size_t)-1 - align) return 0;   /* rounding up would wrap */
    /* aligned_alloc wants a size that is a multiple of the alignment */
    size = size ? (size + align - 1) & ~(align - 1) : align;
    return aligned_alloc(align, size);
}

__attribute__((weak, used, export_name("wc_free")))
void wc_free(void *ptr) {
    free(ptr);
}

#ifdef __cplusplus
}
#endif

#endif /* __has_include(<stdlib.h>) */
#endif /* __wasm__ && !WASMCART_NO_ALLOC */


// ABI version
#define WC_ABI_VERSION 4

// Button bitmask
#define WC_BTN_A       (1 << 0)
#define WC_BTN_B       (1 << 1)
#define WC_BTN_X       (1 << 2)
#define WC_BTN_Y       (1 << 3)
#define WC_BTN_L       (1 << 4)
#define WC_BTN_R       (1 << 5)
#define WC_BTN_START   (1 << 6)
#define WC_BTN_SELECT  (1 << 7)
#define WC_BTN_UP      (1 << 8)
#define WC_BTN_DOWN    (1 << 9)
#define WC_BTN_LEFT    (1 << 10)
#define WC_BTN_RIGHT   (1 << 11)
#define WC_BTN_L3      (1 << 12)
#define WC_BTN_R3      (1 << 13)
// ABI v4 additions, completing parity with SDL2's controller button set (and
// libretro's, which mirrors it). Bits 0-13 above keep the meanings they have
// always had. A pad that lacks one of these simply never sets the bit, the
// same way a desktop never fills the nine touch slots -- so a cart may read
// them unconditionally.
#define WC_BTN_GUIDE    (1 << 14)  // the centre/home/logo button
#define WC_BTN_MISC1    (1 << 15)  // share/capture/microphone, varies by pad
#define WC_BTN_PADDLE1  (1 << 16)  // upper right paddle (Elite/Pro layouts)
#define WC_BTN_PADDLE2  (1 << 17)  // upper left paddle
#define WC_BTN_PADDLE3  (1 << 18)  // lower right paddle
#define WC_BTN_PADDLE4  (1 << 19)  // lower left paddle
#define WC_BTN_TOUCHPAD (1 << 20)  // clicking the touchpad itself (DualShock)
// Bits 21-31 are reserved. The field is u32 so this list can grow without
// another breaking change; a cart must not assign its own meaning to them.

// Full travel on a trigger, matching SDL2 and libretro.
#define WC_TRIGGER_MAX      32767
// Where a runtime presenting triggers as digital buttons should call them
// pressed. Deliberately low rather than half travel: a pad resting slightly
// off zero would sit near a halfway line and flicker, and the browser's
// Gamepad API reports pressed well before half travel too. A cart reading the
// analog value directly should pick its own threshold.
#define WC_TRIGGER_PRESSED  3277   /* ~10% of full travel */

// Pad struct (20 bytes — must match host PAD_SIZE)
//
// EVERY ANALOG AXIS IS int16, TRIGGERS INCLUDED (ABI v4). Sticks are
// -32768..32767 and triggers are 0..32767, which is bit-for-bit what SDL2
// (SDL_GameControllerGetAxis: "ranging from -32768 to 32767. Triggers,
// however, range from 0 to 32767") and libretro (RETRO_DEVICE_ANALOG:
// "Analog buttons are reported in the range of [0, 0x7fff]") already report.
// So a native host assigns the value through with no arithmetic at all.
//
// The sticks were always int16 and always matched. Triggers were a uint8 for
// the first three ABI versions, and that one inconsistency caused three
// separate host bugs: a trigger scaled like a stick wrapped its byte and
// reported garbage that moved on its own, another host shifted by 8 instead
// of 7 so a full press read as half, and a third fed 0..1 into a transform
// expecting -1..1 so both triggers read as HELD at rest. The byte did not
// cause those directly; it invited them, because every host had to remember
// that one axis was a different width from the others, and three in a row
// did not. Uniform width removes the trap rather than fixing it again.
typedef struct {
    uint32_t buttons;        // WC_BTN_* bitmask; bits 21-31 reserved
    int16_t  left_x;
    int16_t  left_y;
    int16_t  right_x;
    int16_t  right_y;
    int16_t  left_trigger;   // 0..32767, never negative
    int16_t  right_trigger;  // 0..32767, never negative
    uint8_t  connected;
    uint8_t  _pad[3];
} wc_pad_t;

// Time struct (20 bytes, 8-byte aligned)
//
// delta_ms is CLAMPED by the host (250ms in the reference hosts). Any stall
// inflates a raw delta -- a GC pause, a disk hit, a breakpoint, a backgrounded
// tab -- and integrating velocity by an unclamped dt moves an object a stall's
// worth of distance in one step, through whatever it should have hit. Every
// engine caps this for the same reason. time_ms stays consistent with the
// deltas you were actually handed, and never runs backwards.
typedef struct {
    double  time_ms;
    double  delta_ms;
    uint32_t frame;
} wc_time_t;

// Host info struct (written by host before wc_init, read by cart)
// Cart allocates this in static memory and puts its address in wc_info_t.host_info_ptr.
// Host writes preferred resolution etc. before calling wc_init().
// Cart reads during wc_init() and may adapt its resolution/framebuffer accordingly.
typedef struct {
    uint32_t preferred_width;   // host's preferred/native width (0 = no preference)
    uint32_t preferred_height;  // host's preferred/native height (0 = no preference)
    uint32_t _reserved0;        // (was host_fps — unused, carts use wc_time.delta_ms instead)
    uint32_t audio_sample_rate; // host audio rate (e.g. 48000)
    uint32_t flags;             // WC_HOST_FLAG_* (wc_cart.h has DETERMINISTIC); read once at wc_init
    // Offset 20, written only when the cart sets WC_FLAG_HOST_THREADS (a cart
    // built before it has a 20-byte struct, and the host must not write past it).
    uint32_t hardware_threads;  // the host machine's hardware threads (logical CPUs
                                // this process may use); 0 = unknown. Read once at wc_init
    // Offset 24, written only when the cart sets WC_FLAG_HOST_QUALITY (a cart
    // built before it has a 24-byte struct, and the host must not write past it).
    uint32_t preferred_quality; // the graphics quality preset the host would like the
                                // cart to start at: WC_QUALITY_* below, 0 = no preference.
                                // A hint: the player's own choice wins, and a
                                // deterministic run ignores it. Read once at wc_init
} wc_host_info_t;

// wc_host_info_t.preferred_quality (SPEC.md, "wc_host_info_t")
#define WC_QUALITY_NONE     0u
#define WC_QUALITY_VERY_LOW 1u
#define WC_QUALITY_LOW      2u
#define WC_QUALITY_MEDIUM   3u
#define WC_QUALITY_HIGH     4u
#define WC_QUALITY_ULTRA    5u

// Host-info flag: the host selected WebGPU for a cart that imports BOTH the
// `gl` module and WebGPU functions (SPEC.md, "WebGPU"). 0 means GL. A cart
// importing only one API never needs to read it.
#ifndef WC_HOST_FLAG_GPU_WGPU
#define WC_HOST_FLAG_GPU_WGPU (1u << 1)
#endif

// Pointer struct (8 bytes — unified mouse/touch, ABI v3)
typedef struct {
    int16_t  x;        // cart-space X coordinate
    int16_t  y;        // cart-space Y coordinate
    uint8_t  buttons;  // bitmask: bit0=primary, bit1=secondary, bit2=middle
    uint8_t  active;   // 1 if this pointer exists
    uint8_t  _pad[2];
} wc_pointer_t;

// Scroll wheel (8 bytes — ABI v3.1)
//
// SEPARATE FROM THE POINTER ARRAY, because a wheel is not a position: it
// has no coordinates, no press, and no identity to track across frames.
// It is a DELTA, and deltas belong beside wc_time.delta_ms rather than in
// a table of ten things that each have an x and a y.
//
// Units are 1/120 of a notch — the WHEEL_DELTA convention. One click of a
// notched mouse wheel is 120; a trackpad or a free-spin wheel reports
// whatever fraction it actually moved, so smooth scrolling survives the
// trip instead of being rounded to a click. Divide by 120.0 to get
// "notches", which is what LOVE-shaped runtimes hand to wheelmoved().
//
// PER-FRAME, HOST-WRITTEN, HOST-CLEARED: the host accumulates every wheel
// event it receives, writes the total before calling wc_render, and zeroes
// it afterwards. The cart only ever reads. A cart that never reads it is
// byte-for-byte unaffected, and a device with no wheel simply leaves zero
// here forever -- which is the same shape as the nine touch slots a
// desktop never fills.
typedef struct {
    int32_t dx;        // horizontal scroll, 1/120 notch (right positive)
    int32_t dy;        // vertical scroll, 1/120 notch (UP positive)
} wc_wheel_t;

// Keyboard keycodes (USB HID scancodes, ABI v3)
#define WC_KEY_A  0x04
#define WC_KEY_B  0x05
#define WC_KEY_C  0x06
#define WC_KEY_D  0x07
#define WC_KEY_E  0x08
#define WC_KEY_F  0x09
#define WC_KEY_G  0x0A
#define WC_KEY_H  0x0B
#define WC_KEY_I  0x0C
#define WC_KEY_J  0x0D
#define WC_KEY_K  0x0E
#define WC_KEY_L  0x0F
#define WC_KEY_M  0x10
#define WC_KEY_N  0x11
#define WC_KEY_O  0x12
#define WC_KEY_P  0x13
#define WC_KEY_Q  0x14
#define WC_KEY_R  0x15
#define WC_KEY_S  0x16
#define WC_KEY_T  0x17
#define WC_KEY_U  0x18
#define WC_KEY_V  0x19
#define WC_KEY_W  0x1A
#define WC_KEY_X  0x1B
#define WC_KEY_Y  0x1C
#define WC_KEY_Z  0x1D
#define WC_KEY_1  0x1E
#define WC_KEY_2  0x1F
#define WC_KEY_3  0x20
#define WC_KEY_4  0x21
#define WC_KEY_5  0x22
#define WC_KEY_6  0x23
#define WC_KEY_7  0x24
#define WC_KEY_8  0x25
#define WC_KEY_9  0x26
#define WC_KEY_0  0x27
#define WC_KEY_ENTER      0x28
#define WC_KEY_ESCAPE     0x29
#define WC_KEY_BACKSPACE  0x2A
#define WC_KEY_TAB        0x2B
#define WC_KEY_SPACE      0x2C
#define WC_KEY_MINUS      0x2D
#define WC_KEY_EQUAL      0x2E
#define WC_KEY_LBRACKET   0x2F
#define WC_KEY_RBRACKET   0x30
#define WC_KEY_BACKSLASH  0x31
#define WC_KEY_SEMICOLON  0x33
#define WC_KEY_QUOTE      0x34
#define WC_KEY_GRAVE      0x35
#define WC_KEY_COMMA      0x36
#define WC_KEY_PERIOD     0x37
#define WC_KEY_SLASH      0x38
#define WC_KEY_CAPSLOCK   0x39
#define WC_KEY_F1   0x3A
#define WC_KEY_F2   0x3B
#define WC_KEY_F3   0x3C
#define WC_KEY_F4   0x3D
#define WC_KEY_F5   0x3E
#define WC_KEY_F6   0x3F
#define WC_KEY_F7   0x40
#define WC_KEY_F8   0x41
#define WC_KEY_F9   0x42
#define WC_KEY_F10  0x43
#define WC_KEY_F11  0x44
#define WC_KEY_F12  0x45
#define WC_KEY_INSERT     0x49
#define WC_KEY_HOME       0x4A
#define WC_KEY_PAGEUP     0x4B
#define WC_KEY_DELETE     0x4C
#define WC_KEY_END        0x4D
#define WC_KEY_PAGEDOWN   0x4E
#define WC_KEY_RIGHT      0x4F
#define WC_KEY_LEFT       0x50
#define WC_KEY_DOWN       0x51
#define WC_KEY_UP         0x52
#define WC_KEY_NUMLOCK    0x53
#define WC_KEY_KP_DIVIDE  0x54
#define WC_KEY_KP_MULTIPLY 0x55
#define WC_KEY_KP_MINUS   0x56
#define WC_KEY_KP_PLUS    0x57
#define WC_KEY_KP_ENTER   0x58
#define WC_KEY_KP_1       0x59
#define WC_KEY_KP_2       0x5A
#define WC_KEY_KP_3       0x5B
#define WC_KEY_KP_4       0x5C
#define WC_KEY_KP_5       0x5D
#define WC_KEY_KP_6       0x5E
#define WC_KEY_KP_7       0x5F
#define WC_KEY_KP_8       0x60
#define WC_KEY_KP_9       0x61
#define WC_KEY_KP_0       0x62
#define WC_KEY_KP_PERIOD  0x63
#define WC_KEY_LCTRL   0xE0
#define WC_KEY_LSHIFT  0xE1
#define WC_KEY_LALT    0xE2
#define WC_KEY_LMETA   0xE3
#define WC_KEY_RCTRL   0xE4
#define WC_KEY_RSHIFT  0xE5
#define WC_KEY_RALT    0xE6
#define WC_KEY_RMETA   0xE7

// Keyboard modifier bitmask (ABI v3)
#define WC_MOD_SHIFT  0x01
#define WC_MOD_CTRL   0x02
#define WC_MOD_ALT    0x04
#define WC_MOD_META   0x08

// Helper: test if a key is down in the key state bitmask
#define WC_KEY_IS_DOWN(keys, keycode) ((keys)[(keycode) >> 3] & (1 << ((keycode) & 7)))

// Cart info flags
#define WC_FLAG_AUDIO_F32  (1 << 0)  // audio ring buffer uses float32 (default: int16)
#define WC_FLAG_NET_PEER   (1 << 1)  // cart wants peer-connection imports (ABI v3)
// (1 << 2) is RESERVED AND UNUSED - it was WC_FLAG_NET_DC before the WebSocket
// and data-channel families merged into one peer-connection family. Hosts must
// ignore it; carts must not set it. WC_FLAG_NET_PEER governs all networking.
#define WC_FLAG_POINTER    (1 << 3)  // cart wants pointer input (ABI v3)
#define WC_FLAG_KEYBOARD   (1 << 4)  // cart wants raw keyboard input (ABI v3)
// Both of the following are OPT-IN and default OFF. A cart that sets neither is
// byte-for-byte identical to one built before they existed - see SPEC.md.
#define WC_FLAG_DEBUG      (1 << 5)  // cart exports wc_debug_state() (see wc_cart.h)
#define WC_FLAG_DETERMINISTIC (1 << 6) // cart honors host deterministic mode
// The cart's wc_host_info_t has hardware_threads (24 bytes): the host writes it.
// wc_cart.h's WC_FILL_INFO sets it (its wc_host_info_t is this header's).
#define WC_FLAG_HOST_THREADS (1 << 7)
// The cart's wc_host_info_t has preferred_quality (28 bytes): the host writes it.
// wc_cart.h's WC_FILL_INFO sets it (its wc_host_info_t is this header's).
#define WC_FLAG_HOST_QUALITY (1 << 8)

// Info struct (returned by wc_get_info)
typedef struct {
    uint32_t version;
    uint32_t width;
    uint32_t height;
    uint32_t fb_ptr;
    uint32_t audio_ptr;
    uint32_t audio_cap;
    uint32_t audio_write_ptr;
    uint32_t input_ptr;
    uint32_t save_ptr;
    uint32_t save_size;
    uint32_t time_ptr;
    uint32_t host_info_ptr;    // pointer to wc_host_info_t (0 = not supported)
    uint32_t flags;            // cart capability flags (0 = defaults)
    uint32_t audio_sample_rate; // ring buffer sample rate (0 = host decides, typically 48000)
    uint32_t pointer_ptr;      // → wc_pointer_t[10], 0 = not used (ABI v3)
    uint32_t keys_ptr;         // → uint8_t[32] key state bitmask, 0 = not used (ABI v3)
    uint32_t gpu_api;          // 0=2D framebuffer, 1=WebGL2/GLES3, 2=WebGPU (SPEC.md);
                               // anything else is refused at load
    uint32_t wheel_ptr;        // → wc_wheel_t, 0 = not used (ABI v3.1)
} wc_info_t;

// Optional host import: debug logging
#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_log")))
extern void wc_log(const char* ptr, unsigned int len);
#else
static inline void wc_log(const char* ptr, unsigned int len) { (void)ptr; (void)len; }
#endif

// Helper: log a string literal
#define WC_LOG(s) wc_log(s, sizeof(s) - 1)

// Optional debug annotation (OPT-IN, default OFF). Stamps {frame, id} into a
// debug-capable host's event trace so a run or replay is navigable by event.
// An UNCALLED import is not emitted into the wasm binary, so merely declaring
// this keeps a cart with no call sites byte-identical. Keep call sites behind
// your own debug #ifdef. Play-only hosts stub it; see SPEC.md "Debug events".
#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_debug_mark")))
extern void wc_debug_mark(unsigned int id);
#else
static inline void wc_debug_mark(unsigned int id) { (void)id; }
#endif

// Optional host import: query gamepad device name
// Returns bytes written to buf (0 if pad_id invalid or no name available).
// The host provides the SDL controller name, Gamepad API id, or "Keyboard".
#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_pad_name")))
extern int wc_pad_name(unsigned int pad_id, char* buf, unsigned int buf_len);
#else
static inline int wc_pad_name(unsigned int pad_id, char* buf, unsigned int buf_len) {
    (void)pad_id; (void)buf; (void)buf_len; return 0;
}
#endif

// --- Text input (ABI v3) ---
// For name entry, chat, seeds -- anything where the player types CHARACTERS
// rather than pressing game buttons.
//
// The raw keyboard ABI (WC_FLAG_KEYBOARD, wc_kb_on_down) reports HID
// scancodes: physical key positions. That is right for gameplay and wrong for
// text, because a scancode is not a character. Shift+2 is "@" on a US layout
// and a quote mark on several European ones; e-acute has no scancode at all.
// Rather than have every cart reimplement keyboard layouts, the host hands
// over text the OS has ALREADY composed -- layout, shift, dead keys, compose
// sequences and IME commits all applied.
//
// Cart export (optional):
//   void wc_on_text(const char* utf8, uint32_t len);
// The pointer is valid only for the duration of the call: copy what you need.
// `utf8` is NOT null-terminated, and one call may carry several codepoints (an
// IME commits a whole word at once), so always honour `len`.
//
// Host imports:
//   void wc_text_input_begin(void);   start receiving text
//   void wc_text_input_end(void);     stop
//   unsigned int wc_text_input_active(void);
//
// Text input is OFF until the cart asks for it, and that is load-bearing on
// two counts. On mobile it is what raises and dismisses the on-screen
// keyboard. And while it is active a host suppresses gameplay key bindings --
// otherwise typing "w" into a chat box also walks the player forward.
//
// Editing keys stay on the keyboard ABI: backspace, arrows and enter are key
// presses, not characters, so a cart drawing its own text field reads those
// through wc_kb_on_down and appends characters from wc_on_text.
#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_text_input_begin")))
extern void wc_text_input_begin(void);
__attribute__((import_module("env"), import_name("wc_text_input_end")))
extern void wc_text_input_end(void);
__attribute__((import_module("env"), import_name("wc_text_input_active")))
extern unsigned int wc_text_input_active(void);
#else
static inline void wc_text_input_begin(void) {}
static inline void wc_text_input_end(void) {}
static inline unsigned int wc_text_input_active(void) { return 0; }
#endif

// --- Lifecycle (ABI v3) ---
// Optional cart exports. Export any subset; the host skips the ones you omit.
//
//   void wc_on_suspend(void);       host is about to STOP calling wc_render
//   void wc_on_resume(void);        host is about to start calling it again
//   void wc_on_focus_lost(void);    still running, no longer the active window
//   void wc_on_focus_gained(void);  active window again
//
// Suspend and focus are deliberately separate. Minimizing a window or hiding a
// tab suspends the cart -- it stops running entirely. Alt-tabbing only takes
// focus: the cart keeps rendering, which is what lets a game pause gameplay
// without going dark. Conflating them means a game either cannot auto-pause on
// alt-tab, or wrongly freezes when it should still be drawing.
//
// The host owns suspension. While suspended it does not call wc_render at all,
// so a cart that exports NONE of these still behaves correctly -- it is simply
// not running. You never have to handle lifecycle to be correct; you handle it
// to be polite (pause audio, drop a netplay connection, flush state).
//
// The host also rebases the clock across a suspend, so the first resumed frame
// reports a normal wc_time_t.delta_ms rather than the whole gap. Without that a
// ten-minute background stint would arrive as a 600000ms delta and teleport
// anything integrating velocity by dt straight through the world.
//
// Ordering is guaranteed: suspending emits wc_on_focus_lost before
// wc_on_suspend, and resuming emits wc_on_resume before wc_on_focus_gained, so
// the focus pair is always balanced across a round trip.
//
// Declare them like any other export:
//   __attribute__((export_name("wc_on_suspend")))
//   void wc_on_suspend(void) { audio_pause(); }

// --- Loop inversion (ABI v3) ---
// For engines ported from native code that own their main loop: they run
// `while (running) { ... }` internally and never return, while wasmcart expects
// wc_render() back once per frame.
//
// Build the cart with binaryen's asyncify pass targeting this import:
//   emcc ... -s ASYNCIFY=1 -s ASYNCIFY_IMPORTS=wc_frame_yield
// then call wc_frame_yield() once per iteration of your own loop. The host
// unwinds the whole engine stack out of wc_render() and rewinds back to exactly
// that point next frame: your loop never notices, and the host gets its frame.
//
// A cart using this MUST also export wc_yield_buffer(), returning a pointer to
// a pre-initialized asyncify stack descriptor -- a {current, end} uint32 pair
// pointing at a stack area big enough for the deepest yield. For example:
//
//   static uint8_t  yield_stack[4096];
//   static uint32_t yield_desc[2];
//   __attribute__((export_name("wc_yield_buffer")))
//   uint32_t wc_yield_buffer(void) {
//       yield_desc[0] = (uint32_t)yield_stack;
//       yield_desc[1] = (uint32_t)yield_stack + sizeof(yield_stack);
//       return (uint32_t)yield_desc;
//   }
//
// A cart that does not export the asyncify functions never triggers any of
// this; the call is a no-op. Hosts always provide the import.
#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_frame_yield")))
extern void wc_frame_yield(void);
#else
static inline void wc_frame_yield(void) {}
#endif

// --- Rumble (ABI v3) ---
// Rumble runs the opposite way to the rest of input: the cart drives it, so it
// is a host import rather than a field in wc_pad_t.
//
// Capability is per-DEVICE, not per-platform, so always ask rather than assume:
// an Xbox 360 pad reports rumble but no trigger rumble, and a keyboard-only
// setup reports none at all. Calls on a pad without rumble are silent no-ops,
// so it is safe (if wasteful) to skip the query.
//
// low  = low-frequency / "strong" motor (0.0 .. 1.0)
// high = high-frequency / "weak" motor  (0.0 .. 1.0)
// Values outside 0..1 are clamped by the host. duration_ms is capped at
// WC_RUMBLE_MAX_MS: the host stops the motors on its own timer, so a cart that
// crashes mid-effect still leaves the controller quiet. For sustained rumble,
// re-arm each frame -- which also means rumble stops when the cart stops.
#define WC_RUMBLE_MAX_MS 5000

#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_pad_has_rumble")))
extern unsigned int wc_pad_has_rumble(unsigned int pad_id);

__attribute__((import_module("env"), import_name("wc_pad_rumble")))
extern void wc_pad_rumble(unsigned int pad_id, float low, float high,
                          unsigned int duration_ms);

__attribute__((import_module("env"), import_name("wc_pad_rumble_stop")))
extern void wc_pad_rumble_stop(unsigned int pad_id);
#else
static inline unsigned int wc_pad_has_rumble(unsigned int pad_id) {
    (void)pad_id; return 0;
}
static inline void wc_pad_rumble(unsigned int pad_id, float low, float high,
                                 unsigned int duration_ms) {
    (void)pad_id; (void)low; (void)high; (void)duration_ms;
}
static inline void wc_pad_rumble_stop(unsigned int pad_id) { (void)pad_id; }
#endif

// --- Runtime code generation (SPEC.md, "Runtime code generation") ---
// Hand the host a wasm module generated at runtime; its exported functions land
// in consecutive slots of the cart's __indirect_function_table. The module may
// import only from namespace "cart" (the cart's own exports). Returns the first
// slot, or WC_JIT_REFUSED / WC_JIT_PENDING (poll *result) / WC_JIT_BUSY.
#define WC_JIT_REFUSED  (-1)
#define WC_JIT_PENDING  (-2)
#define WC_JIT_BUSY     (-3)
// wc_jit_config keys (-1 = no opinion)
#define WC_JIT_CFG_THRESHOLD      0
#define WC_JIT_CFG_OFF            1
#define WC_JIT_CFG_TIERUP         2
#define WC_JIT_CFG_MAX_MODULE     3
#define WC_JIT_CFG_MAX_TOTAL      4
#define WC_JIT_CFG_MAX_FUNCTIONS  5
#define WC_JIT_CFG_MAX_IN_FLIGHT  6
// Restore generation: changes every time the host restores a save state or
// rewinds. Read it at frame (or dispatch) entry; when it differs from the value
// you stored, forget every slot and pending *result cell and re-link lazily.
#define WC_JIT_CFG_RESTORE_GEN    7

#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_jit_link")))
extern int wc_jit_link(const unsigned char *bytes, unsigned int len, int *result);

__attribute__((import_module("env"), import_name("wc_jit_unlink")))
extern void wc_jit_unlink(int first_slot);

__attribute__((import_module("env"), import_name("wc_jit_config")))
extern int wc_jit_config(int key);
#else
static inline int wc_jit_link(const unsigned char *bytes, unsigned int len, int *result) {
    (void)bytes; (void)len; if (result) *result = -1; return -1;
}
static inline void wc_jit_unlink(int first_slot) { (void)first_slot; }
static inline int wc_jit_config(int key) { (void)key; return -1; }
#endif

// --- Input actions (SPEC.md, "Input actions") ---
// Steam Input style: declare named actions in action sets, each with a DEFAULT
// binding to a logical pad input; the host owns the binding (remaps, devices)
// and says what each action is on, so prompts read "Press [Cross] to Jump".
// Optional: a cart that never calls these keeps reading wc_pad_t as before.
#define WC_ACTION_DIGITAL 0
#define WC_ACTION_ANALOG  1
// Logical inputs: 0-20 are WC_BTN_* bit indexes, then the analog ones.
#define WC_IN_NONE     (-1)
#define WC_IN_A        0
#define WC_IN_B        1
#define WC_IN_X        2
#define WC_IN_Y        3
#define WC_IN_L        4
#define WC_IN_R        5
#define WC_IN_START    6
#define WC_IN_SELECT   7
#define WC_IN_UP       8
#define WC_IN_DOWN     9
#define WC_IN_LEFT     10
#define WC_IN_RIGHT    11
#define WC_IN_L3       12
#define WC_IN_R3       13
#define WC_IN_LSTICK   32
#define WC_IN_RSTICK   33
#define WC_IN_LTRIGGER 34
#define WC_IN_RTRIGGER 35
#define WC_IN_DPAD     36
// wc_input_device
#define WC_DEVICE_UNKNOWN        0
#define WC_DEVICE_KEYBOARD_MOUSE 1
#define WC_DEVICE_GAMEPAD        2
#define WC_DEVICE_TOUCH          3
#define WC_DEVICE_REMOTE         4
// wc_action_glyph: (family << 8) | element; 0 = none (draw the label).
// Pad families: element = WC_IN_* position. KEY: HID scancode. MOUSE: 0 left
// 1 right 2 middle 3 wheel 4 motion. TOUCH: 0 tap 1 drag 2 on-screen button.
#define WC_GLYPH_XBOX        1
#define WC_GLYPH_PLAYSTATION 2
#define WC_GLYPH_NINTENDO    3
#define WC_GLYPH_GAMEPAD     4
#define WC_GLYPH_KEY         5
#define WC_GLYPH_MOUSE       6
#define WC_GLYPH_TOUCH       7
#define WC_GLYPH_FAMILY(g)   (((g) >> 8) & 0xff)
#define WC_GLYPH_ELEMENT(g)  ((g) & 0xff)

#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_action_set_add")))
extern int wc_action_set_add(const char *name, unsigned int len);
__attribute__((import_module("env"), import_name("wc_action_add")))
extern int wc_action_add(int set, int kind, int default_input, const char *name, unsigned int len);
__attribute__((import_module("env"), import_name("wc_action_set_activate")))
extern void wc_action_set_activate(int player, int set);
__attribute__((import_module("env"), import_name("wc_action_digital")))
extern int wc_action_digital(int player, int action);
__attribute__((import_module("env"), import_name("wc_action_analog")))
extern int wc_action_analog(int player, int action, float *xy);
__attribute__((import_module("env"), import_name("wc_action_origin")))
extern int wc_action_origin(int player, int action, char *buf, unsigned int cap);
__attribute__((import_module("env"), import_name("wc_action_glyph")))
extern int wc_action_glyph(int player, int action);
__attribute__((import_module("env"), import_name("wc_input_device")))
extern int wc_input_device(int player);
__attribute__((import_module("env"), import_name("wc_input_revision")))
extern unsigned int wc_input_revision(void);
#else
static inline int wc_action_set_add(const char *n, unsigned int l) { (void)n; (void)l; return 0; }
static inline int wc_action_add(int s, int k, int i, const char *n, unsigned int l) {
    (void)s; (void)k; (void)i; (void)n; (void)l; return -1;
}
static inline void wc_action_set_activate(int p, int s) { (void)p; (void)s; }
static inline int wc_action_digital(int p, int a) { (void)p; (void)a; return 0; }
static inline int wc_action_analog(int p, int a, float *xy) { (void)p; (void)a; xy[0] = xy[1] = 0; return 0; }
static inline int wc_action_origin(int p, int a, char *b, unsigned int c) { (void)p; (void)a; (void)b; (void)c; return -1; }
static inline int wc_action_glyph(int p, int a) { (void)p; (void)a; return 0; }
static inline int wc_input_device(int p) { (void)p; return 0; }
static inline unsigned int wc_input_revision(void) { return 1; }
#endif

// One-call helpers. wc_action_new(set, kind, default_input, "Jump") declares
// an action; wc_action_set_new("menu") a set. wc_action_label(player, action)
// returns a printable label: the host's answer, or the logical input's name
// when the host does not know, or "" when the action is unbound on the
// player's device (hide that prompt). The string lives in one of 4 rotating
// static buffers, so up to 4 labels can be used in one printf. Re-read labels
// when wc_input_revision() changes, not every frame.
static inline unsigned int wc__strlen(const char *s) { unsigned int n = 0; while (s[n]) n++; return n; }
static inline int wc_action_set_new(const char *name) { return wc_action_set_add(name, wc__strlen(name)); }
static inline int wc_action_new(int set, int kind, int default_input, const char *name) {
    return wc_action_add(set, kind, default_input, name, wc__strlen(name));
}
static inline const char *wc_input_name(int input) {
    static const char *const btn[] = { "A", "B", "X", "Y", "L", "R", "Start", "Select", "Up", "Down",
        "Left", "Right", "L3", "R3", "Guide", "Misc", "P1", "P2", "P3", "P4", "Touchpad" };
    static const char *const axis[] = { "Left Stick", "Right Stick", "LT", "RT", "D-pad" };
    if (input >= 0 && input <= 20) return btn[input];
    if (input >= 32 && input <= 36) return axis[input - 32];
    return "";
}
static inline const char *wc_action_label(int player, int action, int default_input) {
    static char bufs[4][32];
    static unsigned int next = 0;
    char *b = bufs[next++ & 3];
    int n = wc_action_origin(player, action, b, sizeof bufs[0]);
    if (n > 0) return b;
    if (n == 0) return "";
    return wc_input_name(default_input);
}

// --- Asset API (ABI v2) ---
// For .wasc carts: load assets from the archive at runtime instead of embedding.
// For bare .wasm carts these are not available (don't import them unless you need them).

#ifdef __wasm__
// Query the size of an asset (returns -1 if not found)
__attribute__((import_module("env"), import_name("wc_asset_size")))
extern int wc_asset_size(const char* path, unsigned int path_len);

// Load an asset into cart memory at dest. Returns bytes loaded, or -1 on error.
__attribute__((import_module("env"), import_name("wc_load_asset")))
extern int wc_load_asset(const char* path, unsigned int path_len,
                         void* dest, unsigned int max_size);
#else
static inline int wc_asset_size(const char* path, unsigned int path_len) {
    (void)path; (void)path_len; return -1;
}
static inline int wc_load_asset(const char* path, unsigned int path_len,
                                void* dest, unsigned int max_size) {
    (void)path; (void)path_len; (void)dest; (void)max_size; return -1;
}
#endif

// Helper: load asset by string literal
#define WC_ASSET_SIZE(s) wc_asset_size(s, sizeof(s) - 1)
#define WC_LOAD_ASSET(s, dest, max) wc_load_asset(s, sizeof(s) - 1, dest, max)

// Asset prefetch (additive to v4). Main-thread only. See SPEC "Asset prefetch".
// Read WC_HOST_FLAG_ASSET_PREFETCH from wc_host_info_t.flags once in wc_init
// and call these only when it is set: an older host stubs the imports, and the
// stubs' return values disagree between hosts.
#ifndef WC_HOST_FLAG_ASSET_PREFETCH
#define WC_HOST_FLAG_ASSET_PREFETCH 0x04  // wc_host_info_t.flags: the host implements these
#endif

#define WC_PREFETCH_PENDING   0   // the host is fetching
#define WC_PREFETCH_READY     1   // the bytes are in host memory: wc_load_asset is a copy
#define WC_PREFETCH_MISSING  -1   // no such asset, or an invalid path (as wc_asset_size)
#define WC_PREFETCH_FAILED   -2   // the fetch failed, or the host could not hold the bytes
#define WC_PREFETCH_REFUSED  -3   // nothing started: too many pending, cache full, or a cart thread

#ifdef __wasm__
// Start fetching the whole asset into host memory (or poll it: a repeat call
// with the same path starts nothing). Returns a WC_PREFETCH_* state.
__attribute__((import_module("env"), import_name("wc_asset_prefetch")))
extern int wc_asset_prefetch(const char* path, unsigned int path_len, int priority);

// Drop a prefetch: abort or discard an in-flight one, free a READY one.
__attribute__((import_module("env"), import_name("wc_asset_prefetch_cancel")))
extern void wc_asset_prefetch_cancel(const char* path, unsigned int path_len);
#else
static inline int wc_asset_prefetch(const char* path, unsigned int path_len, int priority) {
    (void)path; (void)path_len; (void)priority; return WC_PREFETCH_READY;
}
static inline void wc_asset_prefetch_cancel(const char* path, unsigned int path_len) {
    (void)path; (void)path_len;
}
#endif

#define WC_ASSET_PREFETCH(s, prio) wc_asset_prefetch(s, sizeof(s) - 1, prio)
#define WC_ASSET_PREFETCH_CANCEL(s) wc_asset_prefetch_cancel(s, sizeof(s) - 1)

// --- Networking API (ABI v3, optional) ---
// One family: peer connections. A connection may be a WebSocket to a server, a
// WebRTC data channel, direct TCP, a relay, MQTT, or a serial cable - whatever
// the host implements. The cart cannot tell and must not care. There is no
// client/server split: which end dialed which is a host-side fact.
//
// Set WC_FLAG_NET_PEER in wc_info_t.flags AND have the manifest grant the
// relevant transport class in its "net" object. Networking is the one
// capability where both are required: reaching a remote machine is a
// permission the packager grants, not one the cart may assert.
//
// Compile with -DWC_USE_NET_PEER to pull in the imports.

// Connection state (wc_peer_state)
#define WC_PEER_CONNECTING 0
#define WC_PEER_OPEN       1
#define WC_PEER_CLOSING    2
#define WC_PEER_CLOSED     3

// Transport properties (wc_peer_transport bitmask). Deliberately properties,
// not a transport name: a name invites carts to branch on the implementation
// this design exists to hide. WC_TRANSPORT_UNKNOWN means the host does not
// characterize it - treat that as "assume nothing".
#define WC_TRANSPORT_UNKNOWN     0x00
#define WC_TRANSPORT_RELIABLE    0x01
#define WC_TRANSPORT_ORDERED     0x02
#define WC_TRANSPORT_LOW_LATENCY 0x04

#ifdef WC_USE_NET_PEER

// Peer imports (cart calls into host)
#ifdef __wasm__
__attribute__((import_module("env"), import_name("wc_peer_open")))
extern int wc_peer_open(const char* addr, unsigned int addr_len);

__attribute__((import_module("env"), import_name("wc_peer_close")))
extern void wc_peer_close(int peer_id);

__attribute__((import_module("env"), import_name("wc_peer_send")))
extern int wc_peer_send(int peer_id, const void* data, unsigned int len);

__attribute__((import_module("env"), import_name("wc_peer_broadcast")))
extern int wc_peer_broadcast(const void* data, unsigned int len);

__attribute__((import_module("env"), import_name("wc_peer_state")))
extern int wc_peer_state(int peer_id);

__attribute__((import_module("env"), import_name("wc_peer_count")))
extern int wc_peer_count(void);

__attribute__((import_module("env"), import_name("wc_peer_id")))
extern int wc_peer_id(unsigned int index);

__attribute__((import_module("env"), import_name("wc_peer_name")))
extern int wc_peer_name(int peer_id, char* dest, unsigned int max_len);

__attribute__((import_module("env"), import_name("wc_peer_transport")))
extern int wc_peer_transport(int peer_id);
#else
static inline int wc_peer_open(const char* addr, unsigned int addr_len) {
    (void)addr; (void)addr_len; return -1;
}
static inline void wc_peer_close(int peer_id) { (void)peer_id; }
static inline int wc_peer_send(int peer_id, const void* data, unsigned int len) {
    (void)peer_id; (void)data; (void)len; return -1;
}
static inline int wc_peer_broadcast(const void* data, unsigned int len) {
    (void)data; (void)len; return -1;
}
static inline int wc_peer_state(int peer_id) {
    (void)peer_id; return WC_PEER_CLOSED;
}
static inline int wc_peer_count(void) { return 0; }
static inline int wc_peer_id(unsigned int index) { (void)index; return -1; }
static inline int wc_peer_name(int peer_id, char* dest, unsigned int max_len) {
    (void)peer_id; (void)dest; (void)max_len; return -1;
}
static inline int wc_peer_transport(int peer_id) {
    (void)peer_id; return WC_TRANSPORT_UNKNOWN;
}
#endif

// Peer exports (cart implements, host calls - all optional).
// Binary only: text frames are meaningful for WebSocket and meaningless for a
// serial cable or raw TCP, so framing belongs to the cart.
//
// peer_id is the handle - stable for the session, key your player table on it.
// name is DISPLAY-ONLY: never assume it is unique, stable across sessions, or
// trustworthy. It arrives from a remote machine, so it is attacker-controlled
// text - bound the length, do not assume valid UTF-8, never use it as a key.
//
// void wc_peer_on_connect(int peer_id, const char* name, unsigned int name_len);
// void wc_peer_on_message(int peer_id, const void* data, unsigned int len);
// void wc_peer_on_disconnect(int peer_id);
// void wc_peer_on_error(int peer_id);

#endif // WC_USE_NET_PEER

// --- OpenGL ES 3.0 API (ABI v2, optional) ---
// Define WC_USE_GL before including this header to enable GL imports.
// Cart GL calls are imported from the "gl" WASM module and routed to the
// host's GL backend (native EGL+GLES3, ANGLE, or WebGL2).

#ifdef WC_USE_GL

// GL type aliases
typedef unsigned int   GLenum;
typedef unsigned char  GLboolean;
typedef unsigned int   GLbitfield;
typedef int            GLint;
typedef unsigned int   GLuint;
typedef int            GLsizei;
typedef float          GLfloat;
typedef signed long int GLsizeiptr;   // wasm32: 4 bytes
typedef signed long int GLintptr;

// GL constants
#define GL_FALSE                          0
#define GL_TRUE                           1
#define GL_NONE                           0

// Clear bits
#define GL_DEPTH_BUFFER_BIT               0x00000100
#define GL_STENCIL_BUFFER_BIT             0x00000400
#define GL_COLOR_BUFFER_BIT               0x00004000

// Primitive types
#define GL_POINTS                         0x0000
#define GL_LINES                          0x0001
#define GL_LINE_LOOP                      0x0002
#define GL_LINE_STRIP                     0x0003
#define GL_TRIANGLES                      0x0004
#define GL_TRIANGLE_STRIP                 0x0005
#define GL_TRIANGLE_FAN                   0x0006

// Data types
#define GL_BYTE                           0x1400
#define GL_UNSIGNED_BYTE                  0x1401
#define GL_SHORT                          0x1402
#define GL_UNSIGNED_SHORT                 0x1403
#define GL_INT                            0x1404
#define GL_UNSIGNED_INT                   0x1405
#define GL_FLOAT                          0x1406
#define GL_HALF_FLOAT                     0x140B

// Enable/Disable
#define GL_BLEND                          0x0BE2
#define GL_CULL_FACE                      0x0B44
#define GL_DEPTH_TEST                     0x0B71
#define GL_DITHER                         0x0BD0
#define GL_POLYGON_OFFSET_FILL            0x8037
#define GL_SCISSOR_TEST                   0x0C11
#define GL_STENCIL_TEST                   0x0B90

// Blend factors
#define GL_ZERO                           0
#define GL_ONE                            1
#define GL_SRC_COLOR                      0x0300
#define GL_ONE_MINUS_SRC_COLOR            0x0301
#define GL_SRC_ALPHA                      0x0302
#define GL_ONE_MINUS_SRC_ALPHA            0x0303
#define GL_DST_ALPHA                      0x0304
#define GL_ONE_MINUS_DST_ALPHA            0x0305
#define GL_DST_COLOR                      0x0306
#define GL_ONE_MINUS_DST_COLOR            0x0307

// Blend equations
#define GL_FUNC_ADD                       0x8006
#define GL_FUNC_SUBTRACT                  0x800A
#define GL_FUNC_REVERSE_SUBTRACT          0x800B

// Depth / Stencil
#define GL_NEVER                          0x0200
#define GL_LESS                           0x0201
#define GL_EQUAL                          0x0202
#define GL_LEQUAL                         0x0203
#define GL_GREATER                        0x0204
#define GL_NOTEQUAL                       0x0205
#define GL_GEQUAL                         0x0206
#define GL_ALWAYS                         0x0207
#define GL_KEEP                           0x1E00
#define GL_REPLACE                        0x1E01
#define GL_INCR                           0x1E02
#define GL_DECR                           0x1E03
#define GL_INCR_WRAP                      0x8507
#define GL_DECR_WRAP                      0x8508
#define GL_INVERT                         0x150A

// Face culling
#define GL_FRONT                          0x0404
#define GL_BACK                           0x0405
#define GL_FRONT_AND_BACK                 0x0408
#define GL_CW                             0x0900
#define GL_CCW                            0x0901

// Buffer targets
#define GL_ARRAY_BUFFER                   0x8892
#define GL_ELEMENT_ARRAY_BUFFER           0x8893

// Buffer usage
#define GL_STATIC_DRAW                    0x88E4
#define GL_DYNAMIC_DRAW                   0x88E8
#define GL_STREAM_DRAW                    0x88E0

// Texture targets
#define GL_TEXTURE_2D                     0x0DE1
#define GL_TEXTURE_CUBE_MAP               0x8513
#define GL_TEXTURE_CUBE_MAP_POSITIVE_X    0x8515
#define GL_TEXTURE_CUBE_MAP_NEGATIVE_X    0x8516
#define GL_TEXTURE_CUBE_MAP_POSITIVE_Y    0x8517
#define GL_TEXTURE_CUBE_MAP_NEGATIVE_Y    0x8518
#define GL_TEXTURE_CUBE_MAP_POSITIVE_Z    0x8519
#define GL_TEXTURE_CUBE_MAP_NEGATIVE_Z    0x851A
#define GL_TEXTURE_3D                     0x806F
#define GL_TEXTURE_2D_ARRAY               0x8C1A
#define GL_TEXTURE_WRAP_R                 0x8072

// Texture params
#define GL_TEXTURE_MIN_FILTER             0x2801
#define GL_TEXTURE_MAG_FILTER             0x2800
#define GL_TEXTURE_WRAP_S                 0x2802
#define GL_TEXTURE_WRAP_T                 0x2803
#define GL_NEAREST                        0x2600
#define GL_LINEAR                         0x2601
#define GL_NEAREST_MIPMAP_NEAREST         0x2700
#define GL_LINEAR_MIPMAP_NEAREST          0x2701
#define GL_NEAREST_MIPMAP_LINEAR          0x2702
#define GL_LINEAR_MIPMAP_LINEAR           0x2703
#define GL_CLAMP_TO_EDGE                  0x812F
#define GL_REPEAT                         0x2901
#define GL_MIRRORED_REPEAT                0x8370

// Texture units
#define GL_TEXTURE0                       0x84C0

// Pixel formats
#define GL_ALPHA                          0x1906
#define GL_RGB                            0x1907
#define GL_RGBA                           0x1908
#define GL_LUMINANCE                      0x1909
#define GL_LUMINANCE_ALPHA                0x190A
#define GL_RED                            0x1903
#define GL_RG                             0x8227
#define GL_R8                             0x8229
#define GL_RG8                            0x822B
#define GL_RGB8                           0x8051
#define GL_RGBA8                          0x8058

// Sized float formats (GLES 3.0 core; on WebGL2 these are renderable only
// with EXT_color_buffer_float, which the reference hosts request at context
// creation. Sampling them with a LINEAR filter additionally wants
// OES_texture_float_linear. Check, don't assume: a format that is legal to
// allocate is not necessarily renderable or filterable on every driver.)
#define GL_R16F                           0x822D
#define GL_RG16F                          0x822F
#define GL_RGBA16F                        0x881A
#define GL_R32F                           0x822E
#define GL_RG32F                          0x8230
#define GL_RGBA32F                        0x8814
#define GL_R11F_G11F_B10F                 0x8C3A
// (GL_HALF_FLOAT / GL_FLOAT, the matching pixel TYPEs, are declared with the
// other data types above.)

// Shader types
#define GL_VERTEX_SHADER                  0x8B31
#define GL_FRAGMENT_SHADER                0x8B30

// Shader params
#define GL_COMPILE_STATUS                 0x8B81
#define GL_LINK_STATUS                    0x8B82
#define GL_VALIDATE_STATUS                0x8B83
#define GL_INFO_LOG_LENGTH                0x8B84

// Framebuffer
#define GL_FRAMEBUFFER                    0x8D40
#define GL_READ_FRAMEBUFFER               0x8CA8
#define GL_DRAW_FRAMEBUFFER               0x8CA9
#define GL_RENDERBUFFER                   0x8D41
#define GL_COLOR_ATTACHMENT0              0x8CE0
// Multiple render targets. GLES 3.0 guarantees at least 4 colour
// attachments; query GL_MAX_COLOR_ATTACHMENTS for the real number rather
// than assuming, since a deferred renderer sized to 8 will fail to complete
// its framebuffer on a driver that offers 4.
#define GL_COLOR_ATTACHMENT1              0x8CE1
#define GL_COLOR_ATTACHMENT2              0x8CE2
#define GL_COLOR_ATTACHMENT3              0x8CE3
#define GL_COLOR_ATTACHMENT4              0x8CE4
#define GL_COLOR_ATTACHMENT5              0x8CE5
#define GL_COLOR_ATTACHMENT6              0x8CE6
#define GL_COLOR_ATTACHMENT7              0x8CE7
#define GL_DEPTH_ATTACHMENT               0x8D00
#define GL_STENCIL_ATTACHMENT             0x8D20
#define GL_DEPTH_STENCIL_ATTACHMENT       0x821A
#define GL_FRAMEBUFFER_COMPLETE           0x8CD5

// Renderbuffer / depth-texture formats
#define GL_DEPTH_COMPONENT16              0x81A5
#define GL_DEPTH_COMPONENT24              0x81A6
#define GL_DEPTH_COMPONENT32F             0x8CAC
#define GL_DEPTH_COMPONENT                0x1902
#define GL_DEPTH_STENCIL                  0x84F9
#define GL_DEPTH24_STENCIL8               0x88F0
#define GL_DEPTH32F_STENCIL8              0x8CAD
#define GL_UNSIGNED_INT_24_8              0x84FA

// Limits, for glGetIntegerv
#define GL_MAX_COLOR_ATTACHMENTS          0x8CDF
#define GL_MAX_DRAW_BUFFERS               0x8824
#define GL_MAX_TEXTURE_SIZE               0x0D33
#define GL_MAX_CUBE_MAP_TEXTURE_SIZE      0x851C
#define GL_MAX_3D_TEXTURE_SIZE            0x8073
#define GL_MAX_ARRAY_TEXTURE_LAYERS       0x88FF
#define GL_MAX_TEXTURE_IMAGE_UNITS        0x8872
#define GL_MAX_SAMPLES                    0x8D57

// GetString
#define GL_VENDOR                         0x1F00
#define GL_RENDERER                       0x1F01
#define GL_VERSION                        0x1F02
#define GL_EXTENSIONS                     0x1F03  // glGetStringi(GL_EXTENSIONS, i)
#define GL_NUM_EXTENSIONS                 0x821D  // glGetIntegerv: how many i there are

// Errors
#define GL_NO_ERROR                       0

// ─── GL Function Declarations ─────────────────────────────────────────

#ifdef __wasm__
#define _GL_IMPORT(name) __attribute__((import_module("gl"), import_name(#name)))
#else
#define _GL_IMPORT(name)
#endif

// State
_GL_IMPORT(glEnable)      extern void glEnable(GLenum cap);
_GL_IMPORT(glDisable)     extern void glDisable(GLenum cap);
_GL_IMPORT(glGetError)    extern GLenum glGetError(void);
_GL_IMPORT(glFinish)      extern void glFinish(void);
_GL_IMPORT(glFlush)       extern void glFlush(void);
_GL_IMPORT(glHint)        extern void glHint(GLenum target, GLenum mode);
_GL_IMPORT(glPixelStorei) extern void glPixelStorei(GLenum pname, GLint param);
_GL_IMPORT(glGetIntegerv) extern void glGetIntegerv(GLenum pname, GLint* data);
_GL_IMPORT(glGetString)   extern const unsigned char* glGetString(GLenum name);
// One extension name per index, 0 to GL_NUM_EXTENSIONS - 1 (GLES 3.0). The
// string lives in the cart heap like glGetString's (see the note at the top).
_GL_IMPORT(glGetStringi)  extern const unsigned char* glGetStringi(GLenum name, GLuint index);

// Viewport / Clear
_GL_IMPORT(glViewport)     extern void glViewport(GLint x, GLint y, GLsizei w, GLsizei h);
_GL_IMPORT(glScissor)      extern void glScissor(GLint x, GLint y, GLsizei w, GLsizei h);
_GL_IMPORT(glClear)        extern void glClear(GLbitfield mask);
_GL_IMPORT(glClearColor)   extern void glClearColor(GLfloat r, GLfloat g, GLfloat b, GLfloat a);
_GL_IMPORT(glClearDepthf)  extern void glClearDepthf(GLfloat d);
_GL_IMPORT(glClearStencil) extern void glClearStencil(GLint s);

// Blending
_GL_IMPORT(glBlendFunc)            extern void glBlendFunc(GLenum sfactor, GLenum dfactor);
_GL_IMPORT(glBlendFuncSeparate)    extern void glBlendFuncSeparate(GLenum srcRGB, GLenum dstRGB, GLenum srcA, GLenum dstA);
_GL_IMPORT(glBlendEquation)        extern void glBlendEquation(GLenum mode);
_GL_IMPORT(glBlendEquationSeparate) extern void glBlendEquationSeparate(GLenum modeRGB, GLenum modeAlpha);
_GL_IMPORT(glBlendColor)           extern void glBlendColor(GLfloat r, GLfloat g, GLfloat b, GLfloat a);
_GL_IMPORT(glColorMask)            extern void glColorMask(GLboolean r, GLboolean g, GLboolean b, GLboolean a);

// Depth / Stencil
_GL_IMPORT(glDepthFunc)            extern void glDepthFunc(GLenum func);
_GL_IMPORT(glDepthMask)            extern void glDepthMask(GLboolean flag);
_GL_IMPORT(glDepthRangef)          extern void glDepthRangef(GLfloat n, GLfloat f);
_GL_IMPORT(glStencilFunc)          extern void glStencilFunc(GLenum func, GLint ref, GLuint mask);
_GL_IMPORT(glStencilFuncSeparate)  extern void glStencilFuncSeparate(GLenum face, GLenum func, GLint ref, GLuint mask);
_GL_IMPORT(glStencilOp)            extern void glStencilOp(GLenum fail, GLenum zfail, GLenum zpass);
_GL_IMPORT(glStencilOpSeparate)    extern void glStencilOpSeparate(GLenum face, GLenum sfail, GLenum dpfail, GLenum dppass);
_GL_IMPORT(glStencilMask)          extern void glStencilMask(GLuint mask);
_GL_IMPORT(glStencilMaskSeparate)  extern void glStencilMaskSeparate(GLenum face, GLuint mask);

// Face culling
_GL_IMPORT(glCullFace)       extern void glCullFace(GLenum mode);
_GL_IMPORT(glFrontFace)      extern void glFrontFace(GLenum mode);
_GL_IMPORT(glPolygonOffset)  extern void glPolygonOffset(GLfloat factor, GLfloat units);
_GL_IMPORT(glLineWidth)      extern void glLineWidth(GLfloat width);

// Buffers
_GL_IMPORT(glGenBuffers)    extern void glGenBuffers(GLsizei n, GLuint* buffers);
_GL_IMPORT(glDeleteBuffers) extern void glDeleteBuffers(GLsizei n, const GLuint* buffers);
_GL_IMPORT(glBindBuffer)    extern void glBindBuffer(GLenum target, GLuint buffer);
_GL_IMPORT(glBufferData)    extern void glBufferData(GLenum target, GLsizeiptr size, const void* data, GLenum usage);
_GL_IMPORT(glBufferSubData) extern void glBufferSubData(GLenum target, GLintptr offset, GLsizeiptr size, const void* data);

// Textures
_GL_IMPORT(glGenTextures)    extern void glGenTextures(GLsizei n, GLuint* textures);
_GL_IMPORT(glDeleteTextures) extern void glDeleteTextures(GLsizei n, const GLuint* textures);
_GL_IMPORT(glBindTexture)    extern void glBindTexture(GLenum target, GLuint texture);
_GL_IMPORT(glActiveTexture)  extern void glActiveTexture(GLenum texture);
_GL_IMPORT(glTexImage2D)     extern void glTexImage2D(GLenum target, GLint level, GLint internalformat, GLsizei width, GLsizei height, GLint border, GLenum format, GLenum type, const void* pixels);
_GL_IMPORT(glTexSubImage2D)  extern void glTexSubImage2D(GLenum target, GLint level, GLint xoffset, GLint yoffset, GLsizei width, GLsizei height, GLenum format, GLenum type, const void* pixels);
_GL_IMPORT(glTexParameteri)  extern void glTexParameteri(GLenum target, GLenum pname, GLint param);
_GL_IMPORT(glTexParameterf)  extern void glTexParameterf(GLenum target, GLenum pname, GLfloat param);
_GL_IMPORT(glGenerateMipmap) extern void glGenerateMipmap(GLenum target);
_GL_IMPORT(glCompressedTexImage2D) extern void glCompressedTexImage2D(GLenum target, GLint level, GLenum internalformat, GLsizei width, GLsizei height, GLint border, GLsizei imageSize, const void* data);

// 3D / array textures (GLES 3.0). GL_TEXTURE_3D holds a volume, and
// GL_TEXTURE_2D_ARRAY holds independent layers that do NOT filter into each
// other -- the distinction matters: a texture atlas as an array avoids the
// bleed a 3D texture would introduce between slices.
_GL_IMPORT(glTexImage3D)     extern void glTexImage3D(GLenum target, GLint level, GLint internalformat, GLsizei width, GLsizei height, GLsizei depth, GLint border, GLenum format, GLenum type, const void* pixels);
_GL_IMPORT(glTexSubImage3D)  extern void glTexSubImage3D(GLenum target, GLint level, GLint xoffset, GLint yoffset, GLint zoffset, GLsizei width, GLsizei height, GLsizei depth, GLenum format, GLenum type, const void* pixels);
_GL_IMPORT(glTexStorage3D)   extern void glTexStorage3D(GLenum target, GLsizei levels, GLenum internalformat, GLsizei width, GLsizei height, GLsizei depth);
// A compressed 2D array (or 3D) level: imageSize bytes, every layer's blocks
// one after another. The format must be one the host lists in GL_EXTENSIONS
// (GL_EXT_texture_compression_bptc, _s3tc, _rgtc, ...).
_GL_IMPORT(glCompressedTexImage3D) extern void glCompressedTexImage3D(GLenum target, GLint level, GLenum internalformat, GLsizei width, GLsizei height, GLsizei depth, GLint border, GLsizei imageSize, const void* data);

// Shaders
_GL_IMPORT(glCreateShader)      extern GLuint glCreateShader(GLenum type);
_GL_IMPORT(glDeleteShader)      extern void glDeleteShader(GLuint shader);
_GL_IMPORT(glShaderSource)      extern void glShaderSource(GLuint shader, GLsizei count, const char* const* string, const GLint* length);
_GL_IMPORT(glCompileShader)     extern void glCompileShader(GLuint shader);
_GL_IMPORT(glGetShaderiv)       extern void glGetShaderiv(GLuint shader, GLenum pname, GLint* params);
_GL_IMPORT(glGetShaderInfoLog)  extern void glGetShaderInfoLog(GLuint shader, GLsizei bufSize, GLsizei* length, char* infoLog);

// Programs
_GL_IMPORT(glCreateProgram)      extern GLuint glCreateProgram(void);
_GL_IMPORT(glDeleteProgram)      extern void glDeleteProgram(GLuint program);
_GL_IMPORT(glAttachShader)       extern void glAttachShader(GLuint program, GLuint shader);
_GL_IMPORT(glDetachShader)       extern void glDetachShader(GLuint program, GLuint shader);
_GL_IMPORT(glLinkProgram)        extern void glLinkProgram(GLuint program);
_GL_IMPORT(glUseProgram)         extern void glUseProgram(GLuint program);
_GL_IMPORT(glGetProgramiv)       extern void glGetProgramiv(GLuint program, GLenum pname, GLint* params);
_GL_IMPORT(glGetProgramInfoLog)  extern void glGetProgramInfoLog(GLuint program, GLsizei bufSize, GLsizei* length, char* infoLog);
_GL_IMPORT(glValidateProgram)    extern void glValidateProgram(GLuint program);
_GL_IMPORT(glBindAttribLocation) extern void glBindAttribLocation(GLuint program, GLuint index, const char* name);
_GL_IMPORT(glGetAttribLocation)  extern GLint glGetAttribLocation(GLuint program, const char* name);
_GL_IMPORT(glGetUniformLocation) extern GLint glGetUniformLocation(GLuint program, const char* name);
_GL_IMPORT(glGetActiveAttrib)    extern void glGetActiveAttrib(GLuint program, GLuint index, GLsizei bufSize, GLsizei* length, GLint* size, GLenum* type, char* name);
_GL_IMPORT(glGetActiveUniform)   extern void glGetActiveUniform(GLuint program, GLuint index, GLsizei bufSize, GLsizei* length, GLint* size, GLenum* type, char* name);

// Uniforms
_GL_IMPORT(glUniform1i)  extern void glUniform1i(GLint location, GLint v0);
_GL_IMPORT(glUniform2i)  extern void glUniform2i(GLint location, GLint v0, GLint v1);
_GL_IMPORT(glUniform3i)  extern void glUniform3i(GLint location, GLint v0, GLint v1, GLint v2);
_GL_IMPORT(glUniform4i)  extern void glUniform4i(GLint location, GLint v0, GLint v1, GLint v2, GLint v3);
_GL_IMPORT(glUniform1f)  extern void glUniform1f(GLint location, GLfloat v0);
_GL_IMPORT(glUniform2f)  extern void glUniform2f(GLint location, GLfloat v0, GLfloat v1);
_GL_IMPORT(glUniform3f)  extern void glUniform3f(GLint location, GLfloat v0, GLfloat v1, GLfloat v2);
_GL_IMPORT(glUniform4f)  extern void glUniform4f(GLint location, GLfloat v0, GLfloat v1, GLfloat v2, GLfloat v3);
_GL_IMPORT(glUniform1iv) extern void glUniform1iv(GLint location, GLsizei count, const GLint* value);
_GL_IMPORT(glUniform2iv) extern void glUniform2iv(GLint location, GLsizei count, const GLint* value);
_GL_IMPORT(glUniform3iv) extern void glUniform3iv(GLint location, GLsizei count, const GLint* value);
_GL_IMPORT(glUniform4iv) extern void glUniform4iv(GLint location, GLsizei count, const GLint* value);
_GL_IMPORT(glUniform1fv) extern void glUniform1fv(GLint location, GLsizei count, const GLfloat* value);
_GL_IMPORT(glUniform2fv) extern void glUniform2fv(GLint location, GLsizei count, const GLfloat* value);
_GL_IMPORT(glUniform3fv) extern void glUniform3fv(GLint location, GLsizei count, const GLfloat* value);
_GL_IMPORT(glUniform4fv) extern void glUniform4fv(GLint location, GLsizei count, const GLfloat* value);
_GL_IMPORT(glUniformMatrix2fv) extern void glUniformMatrix2fv(GLint location, GLsizei count, GLboolean transpose, const GLfloat* value);
_GL_IMPORT(glUniformMatrix3fv) extern void glUniformMatrix3fv(GLint location, GLsizei count, GLboolean transpose, const GLfloat* value);
_GL_IMPORT(glUniformMatrix4fv) extern void glUniformMatrix4fv(GLint location, GLsizei count, GLboolean transpose, const GLfloat* value);

// Vertex attribs
_GL_IMPORT(glEnableVertexAttribArray)  extern void glEnableVertexAttribArray(GLuint index);
_GL_IMPORT(glDisableVertexAttribArray) extern void glDisableVertexAttribArray(GLuint index);
_GL_IMPORT(glVertexAttribPointer)      extern void glVertexAttribPointer(GLuint index, GLint size, GLenum type, GLboolean normalized, GLsizei stride, const void* pointer);

// Drawing
_GL_IMPORT(glDrawArrays)   extern void glDrawArrays(GLenum mode, GLint first, GLsizei count);
_GL_IMPORT(glDrawElements)  extern void glDrawElements(GLenum mode, GLsizei count, GLenum type, const void* indices);

// FBOs
_GL_IMPORT(glGenFramebuffers)        extern void glGenFramebuffers(GLsizei n, GLuint* framebuffers);
_GL_IMPORT(glDeleteFramebuffers)     extern void glDeleteFramebuffers(GLsizei n, const GLuint* framebuffers);
_GL_IMPORT(glBindFramebuffer)        extern void glBindFramebuffer(GLenum target, GLuint framebuffer);
_GL_IMPORT(glCheckFramebufferStatus) extern GLenum glCheckFramebufferStatus(GLenum target);
_GL_IMPORT(glFramebufferTexture2D)   extern void glFramebufferTexture2D(GLenum target, GLenum attachment, GLenum textarget, GLuint texture, GLint level);
// Attach ONE layer of an array/3D texture, which is how a renderer draws into
// a single cubemap face or array slice.
_GL_IMPORT(glFramebufferTextureLayer) extern void glFramebufferTextureLayer(GLenum target, GLenum attachment, GLuint texture, GLint level, GLint layer);
_GL_IMPORT(glBlitFramebuffer)        extern void glBlitFramebuffer(GLint srcX0, GLint srcY0, GLint srcX1, GLint srcY1, GLint dstX0, GLint dstY0, GLint dstX1, GLint dstY1, GLbitfield mask, GLenum filter);
_GL_IMPORT(glFramebufferRenderbuffer) extern void glFramebufferRenderbuffer(GLenum target, GLenum attachment, GLenum renderbuffertarget, GLuint renderbuffer);

// RBOs
_GL_IMPORT(glGenRenderbuffers)    extern void glGenRenderbuffers(GLsizei n, GLuint* renderbuffers);
_GL_IMPORT(glDeleteRenderbuffers) extern void glDeleteRenderbuffers(GLsizei n, const GLuint* renderbuffers);
_GL_IMPORT(glBindRenderbuffer)    extern void glBindRenderbuffer(GLenum target, GLuint renderbuffer);
_GL_IMPORT(glRenderbufferStorage) extern void glRenderbufferStorage(GLenum target, GLenum internalformat, GLsizei width, GLsizei height);

// Readback
_GL_IMPORT(glReadPixels) extern void glReadPixels(GLint x, GLint y, GLsizei width, GLsizei height, GLenum format, GLenum type, void* pixels);

// ES3 / VAO
_GL_IMPORT(glGenVertexArrays)       extern void glGenVertexArrays(GLsizei n, GLuint* arrays);
_GL_IMPORT(glDeleteVertexArrays)    extern void glDeleteVertexArrays(GLsizei n, const GLuint* arrays);
_GL_IMPORT(glBindVertexArray)       extern void glBindVertexArray(GLuint array);
_GL_IMPORT(glDrawArraysInstanced)   extern void glDrawArraysInstanced(GLenum mode, GLint first, GLsizei count, GLsizei instancecount);
_GL_IMPORT(glDrawElementsInstanced) extern void glDrawElementsInstanced(GLenum mode, GLsizei count, GLenum type, const void* indices, GLsizei instancecount);
_GL_IMPORT(glVertexAttribDivisor)   extern void glVertexAttribDivisor(GLuint index, GLuint divisor);
_GL_IMPORT(glDrawBuffers)           extern void glDrawBuffers(GLsizei n, const GLenum* bufs);

// WebGL2 UBO / Buffer binding
_GL_IMPORT(glBindBufferBase)        extern void glBindBufferBase(GLenum target, GLuint index, GLuint buffer);
_GL_IMPORT(glBindBufferRange)       extern void glBindBufferRange(GLenum target, GLuint index, GLuint buffer, GLintptr offset, GLsizeiptr size);
_GL_IMPORT(glGetUniformBlockIndex)  extern GLuint glGetUniformBlockIndex(GLuint program, const char* uniformBlockName);
_GL_IMPORT(glUniformBlockBinding)   extern void glUniformBlockBinding(GLuint program, GLuint uniformBlockIndex, GLuint uniformBlockBinding);
_GL_IMPORT(glTexStorage2D)          extern void glTexStorage2D(GLenum target, GLsizei levels, GLenum internalformat, GLsizei width, GLsizei height);

#undef _GL_IMPORT

#endif // WC_USE_GL

#endif // WASMCART_H
