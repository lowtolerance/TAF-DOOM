// Render by instruction. See taf_rbi.c.
#ifndef TAF_RBI_H
#define TAF_RBI_H
#include "doomtype.h"
#include "p_mobj.h"
enum { RBI_VIEW = 1, RBI_STAMP, RBI_COPY, RBI_BOX, RBI_LINE, RBI_TILES, RBI_KEEP, RBI_MELT, RBI_STEP };
enum { RBI_NODE, RBI_SUB, RBI_SECTOR, RBI_SIDE, RBI_TEXTURE, RBI_FLAT };
extern int rbi_on;
void RBI_Mark(int what, int i);
void RBI_Level(void);
void RBI_Thing(mobj_t *m, int lump, int flip);
void RBI_Weapon(int lump, int flip, int x, int y, int bright, int shadow);
void RBI_Begin(void);
void RBI_View(int fuzz);
void RBI_Stamp(byte *to, int x, int y, void *patch, int flip);
void RBI_Copy(byte *from, int sx, int sy, int w, int h, byte *to, int x, int y);
void RBI_Box(int x, int y, int w, int h, int c);
void RBI_Line(int x, int y, int x2, int y2, int c);
void RBI_Tiles(void *flat);
void RBI_Keep(void);
void RBI_Melt(int *y, int w);
void RBI_Step(int ticks);
#endif
