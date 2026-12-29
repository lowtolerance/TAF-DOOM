import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('the door serves callers of different kinds from one process', async () => {
  const saves = mkdtempSync(join(tmpdir(), 'doom-')), child = fork(fileURLToPath(new URL('../src/door.js', import.meta.url)), { serialization: 'advanced' });
  const got = { a: { frames: 0, clips: 0, plays: 0, songs: [], scores: [] }, b: { frames: 0, clips: 0, plays: 0, songs: [], scores: [] } };
  let taking = true;
  try {
    await new Promise((ok, no) => {
      const timer = setTimeout(() => {
        child.kill();
        no(new Error('DOOM door did not become ready within 30 seconds'));
      }, 30_000);
      const failed = error => { clearTimeout(timer); no(error); };
      const exited = (code, signal) => failed(new Error('DOOM door exited before ready (' + (signal ?? code) + '). Check the engine and installed IWAD.'));
      child.once('error', failed);
      child.once('exit', exited);
      child.on('message', m => {
        if (m.t === 'ready') {
          clearTimeout(timer);
          child.off('exit', exited);
          return ok();
        }
        const g = got[m.id];
        if (m.t === 'frame') { g.frames++; g.last = m; if (m.id !== 'a' || taking) child.send({ t: 'shown', id: m.id }); }
        if (m.t === 'probe') child.send({ t: 'heard', id: m.id });
        if (m.t === 'clip') g.clips++;
        if (m.t === 'play') g.plays++;
        if (m.t === 'score') g.scores.push(m);
        if (/^song/.test(m.t)) g.songs.push(m);
        if (m.t === 'end') g.end = m;
      });
    });
    child.send({ t: 'open', id: 'a', cols: 80, rows: 24, saves: join(saves, '1'), sound: true, music: true });
    child.send({ t: 'open', id: 'b', cols: 80, rows: 24, saves: join(saves, '2'), colors: 16, sound: true });
    const key = (id, name) => child.send({ t: 'key', id, key: name.length === 1 ? { name: 'char', ch: name } : { name } });
    await sleep(500);
    let second = false;
    for (const id of ['a', 'b']) {
      const menu = String.fromCodePoint(...got[id].last.ch);
      if (menu.includes('Choose WAD')) {
        if (id === 'b' && menu.includes('freedoom2.wad')) second = true;
        key(id, second ? '2' : '1');
      }
    }
    await sleep(300);
    for (let i = 0; i < 4; i++) { key('a', 'enter'); key('b', 'enter'); await sleep(300); }
    await sleep(1800);
    const text = g => String.fromCodePoint(...[...g.last.ch].slice(-80).map(c => c || 32));
    assert.match(text(got.a), /100%.*E1M1/); assert.match(text(got.b), second ? /100%.*MAP01/ : /100%.*E1M1/);
    child.send({ t: 'link', id: 'b', maxFPS: 4 });
    const other = got.b.frames;
    const before = got.a.frames; await sleep(1000);
    assert.ok(got.b.frames - other > 0 && got.b.frames - other <= 7, 'separate caller pacing');
    assert.ok(got.a.frames - before > 25, `${got.a.frames - before} frames`);
    child.send({ t: 'press', id: 'a', name: 'ctrl', down: true }); await sleep(200); child.send({ t: 'press', id: 'a', name: 'ctrl', down: false }); await sleep(300);
    assert.ok(got.a.plays > 0 && got.a.clips > 0); 
    assert.ok([...got.b.last.fg, ...got.b.last.bg].every(c => c < 16));

    // The title song, then the level's. A song's file comes once, before it is first played.
    const played = got.a.songs.filter(m => m.t === 'song');
    assert.ok(played.length >= 2 && played.every(m => got.a.scores.filter(s => s.song === m.song).length === 1));
    for (const { data, split } of got.a.scores) { assert.match(Buffer.from(data.subarray(0, 4)).toString('latin1'), /^(MThd|MUS\x1a)$/); assert.equal(Buffer.from(data.subarray(split, split + 8)).toString('latin1'), '#OPL_II#'); }
    assert.equal(got.b.songs.length + got.b.scores.length, 0, 'a board that does not ask gets no music');
    got.a.songs.length = 0;

    // Nobody takes caller a's frames for two seconds: the level clock must not move much.
    const time = () => Number(text(got.a).match(/(\d+):(\d\d)\s*$/)[2]), at = time();
    taking = false; await sleep(3000); taking = true; child.send({ t: 'shown', id: 'a' }); await sleep(250);
    assert.ok(time() - at <= 2, `${at} to ${time()}`);
    assert.deepEqual(got.a.songs.map(m => m.t), ['song-pause', 'song-resume'], 'the song stood still too');

    for (const k of ['f2', 'enter', 'h', 'i', 'enter']) { key('a', k); await sleep(200); }
    assert.ok(readdirSync(join(saves, '1')).some(f => /^doomsav/.test(f)), readdirSync(join(saves, '1')).join());
    key('b', 'f12'); await sleep(200);
    assert.equal(got.b.end.reason, 'left');
    child.send({ t: 'close', id: 'a' }); await sleep(200);
    assert.equal(got.a.end.reason, 'closed');
  } finally {
    if (child.pid && child.exitCode == null && child.signalCode == null) {
      const done = new Promise(resolve => child.once('exit', resolve));
      const kill = setTimeout(() => child.kill(), 5000);
      if (child.connected) child.disconnect();
      await done;
      clearTimeout(kill);
    }
    rmSync(saves, { recursive: true, force: true });
  }
});
