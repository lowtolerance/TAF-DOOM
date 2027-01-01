// Render by instruction: what this frame drew, as a list of numbers for the host to read.
// Nothing here changes the game or the picture. Off unless the host asks for it.
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "i_video.h"
#include "p_local.h"
#include "r_local.h"
#include "r_sky.h"
#include "v_video.h"
#include "w_wad.h"
#include "z_zone.h"
#include "taf_rbi.h"

#define EXPORT(name) __attribute__((export_name(#name)))
#define MAXLOG 400000
#define MAXMARK 65536

int rbi_on;
static int log_[MAXLOG], n, out_[40000];
static int level;
static unsigned char node[MAXMARK], sub[MAXMARK], sec[MAXMARK], side[MAXMARK], tex[4096], flat[4096];
// What was touched, in order, so that clearing the marks is cheap.
static int marks[6][MAXMARK], many[6];
static unsigned char *const table[6] = { node, sub, sec, side, tex, flat };
static int things[1024][6], nthings, sprites_[8][4], nsprites;

static void put(int v) { if (n < MAXLOG) log_[n++] = v; }
void RBI_Mark(int what, int i)
{
    if (!rbi_on || i < 0 || i >= (what > 3 ? 4096 : MAXMARK) || table[what][i]) return;
    table[what][i] = 1;
    marks[what][many[what]++] = i;
}
void RBI_Level(void) { level++; }
void RBI_Thing(mobj_t *m, int lump, int flip)
{
    if (!rbi_on || nthings == 1024) return;
    int *t = things[nthings++];
    t[0] = (int) m; t[1] = m->x; t[2] = m->y; t[3] = m->z; t[4] = lump + firstspritelump;
    t[5] = flip | !!(m->flags & MF_SHADOW) << 1 | !!(m->frame & FF_FULLBRIGHT) << 2 |
        ((m->flags & MF_TRANSLATION) >> MF_TRANSSHIFT) << 3;
}
void RBI_Weapon(int lump, int flip, int x, int y, int bright, int shadow)
{
    if (!rbi_on || nsprites == 8) return;
    int *t = sprites_[nsprites++];
    t[0] = lump + firstspritelump; t[1] = x; t[2] = y; t[3] = flip | shadow << 1 | bright << 2;
}
void RBI_Begin(void)
{
    for (int k = 0; k < 6; k++)
    {
        for (int i = 0; i < many[k]; i++) table[k][marks[k][i]] = 0;
        many[k] = 0;
    }
    nthings = nsprites = 0;
}
void RBI_View(int fuzz)
{
    if (!rbi_on) return;
    put(RBI_VIEW); put(level);
    put(viewx); put(viewy); put(viewz); put(viewangle); put(extralight); put(viewplayer->fixedcolormap);
    put(viewwidth); put(viewheight); put(viewwindowx); put(viewwindowy); put(fuzz);
    put(skyflatnum); put(skytexture); put(skytexturemid); put(numnodes);
    put(nthings); for (int i = 0; i < nthings; i++) for (int j = 0; j < 6; j++) put(things[i][j]);
    put(nsprites); for (int i = 0; i < nsprites; i++) for (int j = 0; j < 4; j++) put(sprites_[i][j]);
    put(many[0]); for (int i = 0; i < many[0]; i++) put(marks[0][i]);
    put(many[1]); for (int i = 0; i < many[1]; i++) put(marks[1][i]);
    put(many[2]); for (int i = 0; i < many[2]; i++)
    {
        sector_t *s = &sectors[marks[2][i]];
        put(marks[2][i]); put(s->floorheight); put(s->ceilingheight); put(s->floorpic); put(s->ceilingpic); put(s->lightlevel);
    }
    put(many[3]); for (int i = 0; i < many[3]; i++)
    {
        side_t *s = &sides[marks[3][i]];
        put(marks[3][i]); put(s->textureoffset); put(s->rowoffset); put(s->toptexture); put(s->bottomtexture); put(s->midtexture);
    }
    put(many[4]); for (int i = 0; i < many[4]; i++) put(marks[4][i]);
    put(many[5]); for (int i = 0; i < many[5]; i++) put(marks[5][i]);
}

// ---- drawing on the flat screen ----

extern byte *st_backing_screen;
static int buffer(byte *b) { return b == I_VideoBuffer ? 0 : b == st_backing_screen ? 1 : 2; }
static int lump_of(void *p)
{
    static int last;
    if (last < numlumps && lumpinfo[last].cache == p) return last;
    for (int i = 0; i < numlumps; i++) if (lumpinfo[i].cache == p) return last = i;
    return -1;
}
void RBI_Stamp(byte *to, int x, int y, void *patch, int flip)
{
    if (!rbi_on) return;
    int b = buffer(to), l = b < 2 ? lump_of(patch) : -1;
    if (l < 0) return;
    put(RBI_STAMP); put(b); put(l); put(x); put(y); put(flip);
}
void RBI_Copy(byte *from, int sx, int sy, int w, int h, byte *to, int x, int y)
{
    if (!rbi_on || buffer(from) > 1 || buffer(to) > 1) return;
    put(RBI_COPY); put(buffer(from)); put(sx); put(sy); put(w); put(h); put(buffer(to)); put(x); put(y);
}
void RBI_Box(int x, int y, int w, int h, int c)
{
    if (!rbi_on) return;
    put(RBI_BOX); put(x); put(y); put(w); put(h); put(c);
}
void RBI_Line(int x, int y, int x2, int y2, int c)
{
    if (!rbi_on) return;
    put(RBI_LINE); put(x); put(y); put(x2); put(y2); put(c);
}
void RBI_Tiles(void *flat)
{
    if (!rbi_on) return;
    put(RBI_TILES); put(lump_of(flat));
}
void RBI_Keep(void) { if (rbi_on) put(RBI_KEEP); }
void RBI_Melt(int *y, int w)
{
    if (!rbi_on) return;
    put(RBI_MELT); put(w); for (int i = 0; i < w; i++) put(y[i]);
}
void RBI_Step(int ticks) { if (rbi_on) { put(RBI_STEP); put(ticks); } }

// ---- for the host ----

EXPORT(taf_rbi) void taf_rbi(int on) { rbi_on = on; n = 0; }
EXPORT(taf_rbi_log) int *taf_rbi_log(void) { return log_; }
EXPORT(taf_rbi_count) int taf_rbi_count(void) { int c = n; n = 0; return c; }
EXPORT(taf_rbi_out) int *taf_rbi_out(void) { return out_; }
// Parts of the level that never move. Each call fills out_ and returns how many numbers it wrote.
EXPORT(taf_rbi_node) int taf_rbi_node(int i)
{
    node_t *b = &nodes[i]; int k = 0;
    out_[k++] = b->x; out_[k++] = b->y; out_[k++] = b->dx; out_[k++] = b->dy;
    for (int s = 0; s < 2; s++) for (int j = 0; j < 4; j++) out_[k++] = b->bbox[s][j];
    for (int s = 0; s < 2; s++) out_[k++] = b->children[s] & NF_SUBSECTOR ? -1 - (b->children[s] & ~NF_SUBSECTOR) : b->children[s];
    return k;
}
EXPORT(taf_rbi_sub) int taf_rbi_sub(int i)
{
    subsector_t *s = &subsectors[i]; int k = 0;
    out_[k++] = s->sector - sectors; out_[k++] = s->numlines;
    for (int j = 0; j < s->numlines; j++)
    {
        seg_t *g = &segs[s->firstline + j];
        out_[k++] = g->v1->x; out_[k++] = g->v1->y; out_[k++] = g->v2->x; out_[k++] = g->v2->y;
        out_[k++] = g->angle; out_[k++] = g->offset; out_[k++] = g->sidedef - sides;
        out_[k++] = g->backsector ? g->backsector - sectors : -1;
        out_[k++] = !!(g->linedef->flags & ML_DONTPEGTOP) | !!(g->linedef->flags & ML_DONTPEGBOTTOM) << 1;
    }
    return k;
}
extern int *texturewidthmask, *texturecompositesize, numtextures, numflats;
extern short **texturecolumnlump;
extern unsigned short **texturecolumnofs;
extern byte **texturecomposite;
EXPORT(taf_rbi_size) int taf_rbi_size(int t) { out_[0] = texturewidthmask[t]; out_[1] = textureheight[t]; return 2; }
// Each column's lump and place in it. Joined columns live in a block of their own, returned as an address and a length.
EXPORT(taf_rbi_texture) int taf_rbi_texture(int t)
{
    int w = texturewidthmask[t] + 1, k = 0, joined = 0;
    for (int x = 0; x < w; x++) if (texturecolumnlump[t][x] <= 0) { joined = 1; R_GetColumn(t, x); break; }
    out_[k++] = joined ? (int) texturecomposite[t] : 0; out_[k++] = joined ? texturecompositesize[t] : 0;
    for (int x = 0; x < w; x++) { out_[k++] = texturecolumnlump[t][x]; out_[k++] = texturecolumnofs[t][x]; }
    return k;
}
EXPORT(taf_rbi_moved) int taf_rbi_moved(void)
{
    // Animated pictures: which one each number shows now.
    out_[0] = numtextures; out_[1] = numflats; out_[2] = firstflat; out_[3] = (int) texturetranslation; out_[4] = (int) flattranslation;
    return 5;
}
EXPORT(taf_rbi_table) const void *taf_rbi_table(int i)
{
    return i == 0 ? (const void *) finesine : i == 1 ? (const void *) finetangent : (const void *) tantoangle;
}
