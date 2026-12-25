// The host decides when a tic has passed, so time here is just a count of tics.
#include "i_timer.h"
#include "doomtype.h"
#include "taf.h"

int taf_clock = 1;

int  I_GetTime (void)    { return taf_clock; }
int  I_GetTicks (void)   { return taf_clock * 1000 / TICRATE; }
int  I_GetTimeMS (void)  { return I_GetTicks(); }
void I_Sleep (int ms)    { taf_clock++; } // a loop that waits always moves on
void I_WaitVBL (int count) { }
void I_InitTimer (void)  { }
