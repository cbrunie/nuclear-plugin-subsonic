import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPlaylistReader } from './playlistReader.ts';
import { planPlaylistSync } from './playlistSync.ts';

const library = () => {
  const index = Array.from({ length: 21 }, (_, i) => ({
    id: `n${i}`,
    name: `Playlist ${i}`,
    lastModifiedIso: 't1',
    createdAtIso: 't0',
    isReadOnly: false,
    itemCount: 0,
    totalDurationMs: 0,
    thumbnails: [],
  }));
  const server = index.map(({ name }, i) => ({
    id: `s${i}`,
    name,
    changed: 'c1',
    editable: true,
  }));
  const links = index.map((entry, i) => ({
    nuclearId: entry.id,
    serverId: server[i].id,
    nuclearModified: entry.lastModifiedIso,
    serverChanged: server[i].changed,
  }));
  const reads: string[] = [];
  let reading = false;
  const scan = createPlaylistReader(
    async (id) => {
      assert.equal(reading, false, 'overlapping Nuclear playlist reads');
      reading = true;
      reads.push(id);
      await Promise.resolve();
      reading = false;
      const entry = index.find((e) => e.id === id);
      return entry ? { ...entry, items: [] } : null;
    },
    () => ({ hasServerTracks: false }),
  );
  return { index, server, links, reads, scan };
};

test('21 linked playlists need no local reads until a push or pull', async () => {
  const { index, server, links, reads, scan } = library();
  const plan = async () => {
    const { nuclear, read } = await scan(index, links, server);
    const actions = planPlaylistSync({
      links,
      nuclear,
      server,
      vanished: new Set(),
    });
    for (const action of actions) {
      if (action.type === 'push' || action.type === 'pull') {
        await read(action.link.nuclearId);
      }
    }
    return actions.map((a) => a.type);
  };
  assert.deepEqual(await plan(), []);
  assert.deepEqual(reads, []);
  index[2].lastModifiedIso = 't2';
  server[20].changed = 'c2';
  assert.deepEqual(await plan(), ['push', 'pull']);
  assert.deepEqual(reads, ['n2', 'n20']);
});

test('unlinked playlists are read serially and only changes are rescanned', async () => {
  const { index, reads, scan } = library();
  const { read } = await scan(index, [], []);
  await read('n0');
  assert.deepEqual(reads, index.map((e) => e.id));

  reads.length = 0;
  await scan(index, [], []);
  assert.deepEqual(reads, []);
  index[20].lastModifiedIso = 't2';
  await scan(index, [], []);
  assert.deepEqual(reads, ['n20']);
});

test('a broken link needs details even if the local timestamp is unchanged', async () => {
  const { index, server, links, reads, scan } = library();
  await scan(index, links, server);
  server[0].editable = false;
  const { nuclear } = await scan(index, links, server);
  assert.deepEqual(reads, ['n0']);
  assert.equal(nuclear[0].hasServerTracks, false);
});

test('a deferred read rejects edits made after planning a pull', async () => {
  const { index, server, links, scan } = library();
  server[0].changed = 'c2';
  const { read } = await scan(index, links, server);
  index[0].lastModifiedIso = 't2';
  await assert.rejects(read('n0'), /changed during sync/);
});
