// Doom's side of the TAF port. See taf.c.
#ifndef TAF_H
#define TAF_H
#include "doomtype.h"

enum { TAF_TEXT, TAF_LABEL, TAF_CURSOR, TAF_THERMO, TAF_FIELD, TAF_HUD, TAF_STORY };

extern int taf_clock;
// Two input streams in one world. The host owns the clock and match limits.
extern boolean taf_duel;

// Offer the host some text. Returns 1 if the host will draw it, so Doom should not.
int taf_text(int kind, int x, int y, int a, int b, const char *s);
// A menu label. Its picture is drawn only when the host does not draw text.
void TAF_Label(int x, int y, char *lump);
void taf_present(byte *pixels);
int taf_system(const char *command);
#endif
