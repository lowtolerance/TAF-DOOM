// The platform layer: Doom as a library that a TAF application drives one tic at a time.
//
// The host calls taf_tick() 35 times a second. Each call presents one frame, or a whole run of
// them for a screen melt. Pixels stay 8-bit with a palette. Menus, messages and story text are
// handed over as text, so a terminal can print them as real characters.

#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "doomgeneric.h"
#include "d_event.h"
#include "d_items.h"
#include "d_main.h"
#include "d_player.h"
#include "g_game.h"
#include "i_sound.h"
#include "sounds.h"
#include "i_video.h"
#include "m_controls.h"
#include "m_menu.h"
#include "p_local.h"
#include "r_local.h"
#include "r_main.h"
#include "st_stuff.h"
#include "v_video.h"
#include "w_file.h"
#include "w_wad.h"
#include "z_zone.h"
#include "taf.h"

#define IMPORT(name) __attribute__((import_module("taf"), import_name(#name)))
#define EXPORT(name) __attribute__((export_name(#name)))

IMPORT(frame) void host_frame(const void *pixels, const void *palette, const void *rows, int count);
IMPORT(read)  int  host_read(unsigned offset, void *to, int length);
IMPORT(size)  int  host_size(void);
IMPORT(sound) void host_sound(int id, const void *data, int length, int channel, int volume, int pan);
IMPORT(stop)  void host_stop(int channel);
IMPORT(song)  void host_song(int what, int lump, int value);


extern struct color colors[256]; // b, g, r, unused

// ---- text ----

typedef struct { int kind, x, y, a, b; char s[620]; } row_t;
#define MAXLINES 48
static row_t rows[MAXLINES];
static int nlines, textmode;

int taf_text(int kind, int x, int y, int a, int b, const char *s)
{
    if (!textmode) return 0;
    if (nlines < MAXLINES)
    {
        row_t *l = &rows[nlines++];
        l->kind = kind; l->x = x; l->y = y; l->a = a; l->b = b;
        strncpy(l->s, s, sizeof l->s - 1);
        l->s[sizeof l->s - 1] = 0;
        if (kind == TAF_HUD && a < (int) sizeof l->s) l->s[a] = 0;
    }
    return 1;
}

void TAF_Label(int x, int y, char *lump)
{
    if (!taf_text(TAF_LABEL, x, y, 0, 0, lump))
        V_DrawPatchDirect(x, y, W_CacheLumpName(lump, PU_CACHE));
}

void taf_present(byte *pixels)
{
    host_frame(pixels, colors, rows, nlines);
    nlines = 0;
}

// ---- input ----

static unsigned short keys[64];
static unsigned head, tail;

int DG_GetKey(int *pressed, unsigned char *key)
{
    if (head == tail) return 0;
    unsigned short k = keys[tail++ % 64];
    *pressed = k >> 8; *key = k & 255;
    return 1;
}

EXPORT(taf_key) void taf_key(int pressed, int key)
{
    if (head - tail < 64) keys[head++ % 64] = (!!pressed << 8) | (key & 255);
}

EXPORT(taf_mouse) void taf_mouse(int buttons, int dx, int dy)
{
    event_t e;
    memset(&e, 0, sizeof e);
    e.type = ev_mouse; e.data1 = buttons; e.data2 = dx; e.data3 = dy;
    D_PostEvent(&e);
}

// ---- the game file, read through the host so many callers can share one copy ----

static wad_file_t *open_wad(char *path);
static void close_wad(wad_file_t *w) { Z_Free(w); }
static size_t read_wad(wad_file_t *w, unsigned offset, void *to, size_t n) { return host_read(offset, to, n); }
wad_file_class_t taf_wad_file = { open_wad, close_wad, read_wad };
static wad_file_t *open_wad(char *path)
{
    wad_file_t *w = Z_Malloc(sizeof *w, PU_STATIC, 0);
    w->file_class = &taf_wad_file; w->mapped = NULL; w->length = host_size();
    return w;
}

// ---- sound ----

static snddevice_t devices[] = { SNDDEVICE_SB };
static int until[64]; // when each channel goes quiet, in tics

static boolean snd_init(boolean prefix) { return true; }
static void nothing(void) { }
static int sfx_lump(sfxinfo_t *s)
{
    char name[16] = "ds";
    strncpy(name + 2, s->link ? s->link->name : s->name, 8);
    return W_GetNumForName(name);
}
static void sfx_params(int channel, int volume, int pan) { host_sound(-1, 0, 0, channel, volume, pan); }
static int sfx_start(sfxinfo_t *s, int channel, int volume, int pan)
{
    int n = W_LumpLength(s->lumpnum);
    byte *d = W_CacheLumpNum(s->lumpnum, PU_CACHE);
    int rate = n > 8 ? d[2] | d[3] << 8 : 0;
    if (!rate || channel < 0 || channel >= 64) return -1;
    until[channel] = taf_clock + (n - 8) * TICRATE / rate + 1;
    host_sound(s->lumpnum, d, n, channel, volume, pan);
    return channel;
}
static void sfx_stop(int channel) { if (channel >= 0 && channel < 64) { until[channel] = 0; host_stop(channel); } }
static boolean sfx_playing(int channel) { return channel >= 0 && channel < 64 && until[channel] > taf_clock; }
static void sfx_cache(sfxinfo_t *s, int n) { }
sound_module_t DG_sound_module = { devices, 1, snd_init, nothing, sfx_lump, nothing, sfx_params, sfx_start, sfx_stop, sfx_playing, sfx_cache };

// The host plays the songs. It only has to be told which one, by its place in the game file.
enum { SONG_STOP, SONG_PLAY, SONG_PAUSE, SONG_RESUME, SONG_VOLUME };
static int song; // lump number, 0 for none
static boolean mus_init(void) { return true; }
static void mus_volume(int v) { host_song(SONG_VOLUME, 0, v); }
static void *mus_register(void *d, int n)
{
    for (int i = 1; i < NUMMUSIC; i++) if (S_music[i].data == d) return (void *) S_music[i].lumpnum;
    return NULL;
}
static void mus_play(void *h, boolean loop) { song = (int) h; if (song) host_song(SONG_PLAY, song, loop); }
static void mus_stop(void) { song = 0; host_song(SONG_STOP, 0, 0); }
static void mus_pause(void) { host_song(SONG_PAUSE, 0, 0); }
static void mus_resume(void) { host_song(SONG_RESUME, 0, 0); }
static void mus_free(void *h) { }
static boolean mus_playing(void) { return song != 0; }
music_module_t DG_music_module = { devices, 1, mus_init, nothing, mus_volume, mus_pause, mus_resume, mus_register, mus_free, mus_play, mus_stop, mus_playing, nothing };

int use_libsamplerate = 0; // settings the engine expects to find
float libsamplerate_scale = 0.65f;

// ---- the rest of the platform ----

void DG_Init(void) { }
void DG_DrawFrame(void) { }
void DG_SleepMs(uint32_t ms) { }
uint32_t DG_GetTicksMs(void) { return taf_clock * 1000 / TICRATE; }
void DG_SetWindowTitle(const char *title) { }
int taf_system(const char *command) { return -1; }

static char *args[32];
static int nargs;
EXPORT(taf_arg) void *taf_arg(int length) { return nargs < 31 ? args[nargs++] = calloc(length + 1, 1) : NULL; }

EXPORT(taf_start) void taf_start(void)
{
    joybspeed = 29; // always run
    doomgeneric_Create(nargs, args);
    joybspeed = 29;
}

int taf_seats;

EXPORT(taf_duel_seats) int taf_duel_seats(void) { return taf_seats; }

EXPORT(taf_tick) void taf_tick(void)
{
    if (taf_seats) return;
    taf_clock++;
    doomgeneric_Tick();
}

// A single set of commands advances all players exactly once. Render
// requests below can be dropped, reordered or repeated independently.
EXPORT(taf_duel_tick) int taf_duel_tick(unsigned int a, unsigned int b,
                                       unsigned int c, unsigned int d)
{
    const unsigned int inputs[MAXPLAYERS] = {a, b, c, d};
    if (!taf_seats || gamestate != GS_LEVEL) return 0;
    taf_clock++;
    G_DuelTick(inputs);
    return gamestate == GS_LEVEL;
}

EXPORT(taf_duel_leave) int taf_duel_leave(unsigned int player)
{
    if (player >= taf_seats || !playeringame[player] || gamestate != GS_LEVEL) return 0;
    playeringame[player] = false;
    mobj_t *mo = players[player].mo;
    // Unlink both the visible sprite and its collision box immediately.
    // Keep the inert object allocated until the match ends: live missiles
    // and death cameras can still hold references to their original owner.
    P_UnsetThingPosition(mo);
    mo->thinker.function.acp1 = NULL;
    mo->flags &= ~(MF_SOLID | MF_SHOOTABLE);
    mo->player = NULL;
    return 1;
}

EXPORT(taf_duel_render) void taf_duel_render(unsigned int player)
{
    if (player >= taf_seats || !playeringame[player] || gamestate != GS_LEVEL) return;
    ST_SetPlayerPalette(player);
    // Neither a map with missing textures nor a translucent effect should
    // expose any pixels left over from another seat's previous view.
    memset(I_VideoBuffer, 0, SCREENWIDTH * SCREENHEIGHT);
    R_RenderPlayerView(&players[player]);
    I_FinishUpdate();
}

// Use text for menus and messages, and show the view this large (10: with the status bar, 11: full).
EXPORT(taf_display) void taf_display(int text, int blocks)
{
    textmode = text;
    screenblocks = blocks;
    R_SetViewSize(blocks, 0);
}

extern int cnt_kills[], cnt_items[], cnt_secret[], cnt_time, cnt_par;
extern int saveStringEnter;
extern int WI_State(void);

static int *read_state(int *out, player_t *p)
{
    int i = 0, k, ammo = weaponinfo[p->readyweapon].ammo;
    out[i++] = gamestate;           out[i++] = menuactive;
    out[i++] = paused;              out[i++] = automapactive;
    out[i++] = demoplayback;        out[i++] = usergame;
    out[i++] = gameepisode;         out[i++] = gamemap;
    out[i++] = gameskill;           out[i++] = leveltime / TICRATE;
    out[i++] = p->health;           out[i++] = p->armorpoints;
    out[i++] = p->armortype;        out[i++] = p->readyweapon;
    out[i++] = ammo == am_noammo ? -1 : p->ammo[ammo];
    out[i++] = p->playerstate;      out[i++] = p->damagecount;
    out[i++] = p->killcount;        out[i++] = totalkills;
    out[i++] = p->itemcount;        out[i++] = totalitems;
    out[i++] = p->secretcount;      out[i++] = totalsecret;
    for (k = 0, out[i] = 0; k < NUMCARDS; k++) out[i] |= !!p->cards[k] << k;
    i++;
    for (k = 0, out[i] = 0; k < NUMWEAPONS; k++) out[i] |= !!p->weaponowned[k] << k;
    i++;
    for (k = 0; k < NUMAMMO; k++) { out[i++] = p->ammo[k]; out[i++] = p->maxammo[k]; }
    out[i++] = cnt_kills[0];        out[i++] = cnt_items[0];
    out[i++] = cnt_secret[0];       out[i++] = cnt_time;
    out[i++] = cnt_par;             out[i++] = saveStringEnter;
    out[i++] = gamemode == commercial;
    out[i++] = WI_State();
    if (p->mo) { out[i++] = p->mo->x >> FRACBITS; out[i++] = p->mo->y >> FRACBITS; out[i++] = p->mo->angle >> 24; }
    return out;
}

EXPORT(taf_state) int *taf_state(void)
{
    static int out[48];
    return read_state(out, &players[consoleplayer]);
}

EXPORT(taf_duel_state) int *taf_duel_state(unsigned int player)
{
    static int states[MAXPLAYERS][49 + MAXPLAYERS];
    if (player >= taf_seats) return NULL;
    int *out = read_state(states[player], &players[player]);
    int best = 0;
    boolean rival = false;
    for (int i = 0; i < taf_seats; i++)
    {
        // Earned frags remain even if the victim subsequently leaves.
        int score = 0;
        for (int j = 0; j < taf_seats; j++)
            score += i == j ? -players[i].frags[j] : players[i].frags[j];
        out[48 + i] = score;
        if (i != player && playeringame[i] && (!rival || score > best))
        {
            best = score;
            rival = true;
        }
    }
    out[44] = out[48 + player];
    out[45] = best;
    out[46] = leveltime;
    out[47] = players[player].playerstate;
    out[48 + MAXPLAYERS] = playeringame[player];
    return out;
}
