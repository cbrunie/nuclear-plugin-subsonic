import type { Playlist, PlaylistIndexEntry } from '@nuclearplayer/plugin-sdk';

import type { NuclearSide, PlaylistLink, ServerSide } from './playlistSync';

const matches = (summary: NuclearSide, entry: PlaylistIndexEntry | Playlist) =>
  summary.modified === entry.lastModifiedIso && summary.name === entry.name;

export const createPlaylistReader = (
  getPlaylist: (id: string) => Promise<Playlist | null>,
  details: (playlist: Playlist) => {
    originServerId?: string;
    hasServerTracks: boolean;
  },
) => {
  // Keep only summaries between passes, scoped to this sync session.
  let summaries = new Map<string, NuclearSide>();

  return async (
    index: PlaylistIndexEntry[],
    links: PlaylistLink[],
    server: ServerSide[],
  ) => {
    const editable = new Set(server.filter((s) => s.editable).map((s) => s.id));
    const linked = new Set(
      links.filter((l) => editable.has(l.serverId)).map((l) => l.nuclearId),
    );
    const next = new Map<string, NuclearSide>();
    const loaded = new Map<string, Playlist>();

    // Opening many stores concurrently can deadlock Nuclear when it evicts
    // one of its 20 cached stores. Read serially, including on the first pass.
    for (const entry of index) {
      const { id, name, lastModifiedIso: modified } = entry;
      if (linked.has(id)) {
        // The planner can decide on a push or pull from timestamps alone.
        next.set(id, { id, name, modified });
        continue;
      }

      // New or broken links need the origin and track sources for matching.
      let summary = summaries.get(id);
      if (summary?.hasServerTracks === undefined || !matches(summary, entry)) {
        const playlist = await getPlaylist(id);
        if (!playlist) {
          continue;
        }
        summary = {
          id,
          name: playlist.name,
          modified: playlist.lastModifiedIso,
          ...details(playlist),
        };
        loaded.set(id, playlist);
      }
      next.set(id, summary);
    }
    summaries = next;

    // Actions run serially too. Reuse any playlist just read for matching.
    const read = async (id: string) => {
      const playlist = loaded.get(id) ?? (await getPlaylist(id));
      if (!playlist) {
        throw new Error(`Nuclear playlist ${id} is no longer available`);
      }
      // An edit after planning must win over a pending pull.
      const planned = next.get(id);
      if (!planned || !matches(planned, playlist)) {
        throw new Error(`Nuclear playlist ${id} changed during sync`);
      }
      return playlist;
    };
    return { nuclear: [...next.values()], read };
  };
};
