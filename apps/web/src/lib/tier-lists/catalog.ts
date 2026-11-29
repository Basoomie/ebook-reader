/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Tier lists: where the book cards come from. The library server, or this device's
 * offline copy when the server can't be reached (as the Library does); a request that gets
 * no answer switches to the offline copy and is asked there.
 */

import { LibraryApi } from '$lib/library/api';
import { getLibraryStore, type LibraryConnection } from '$lib/library/library-db';
import {
  askServerFirst,
  isUnreachable,
  noteReachable,
  noteUnreachable,
  offlineCatalog,
  startsOffline
} from '$lib/library/offline/offline-source';
import type { CatalogBook } from '$lib/library/types';
import { lookupInOrder } from '$lib/recently-viewed/lookup';

export type CatalogSource = Pick<LibraryApi, 'books' | 'bookIds' | 'lookup' | 'groups' | 'names'>;

export class TierCatalog {
  constructor(
    readonly connection: LibraryConnection,
    readonly api: LibraryApi,
    public offline: boolean
  ) {}

  get source(): CatalogSource {
    return this.offline ? offlineCatalog() : this.api;
  }

  /** Runs a request on the server, or offline when the server stops answering. */
  async run<T>(request: (source: CatalogSource) => Promise<T>): Promise<T> {
    const wasOffline = this.offline;
    try {
      const answer = await request(this.source);
      if (!wasOffline) noteReachable();
      return answer;
    } catch (error) {
      if (wasOffline || !isUnreachable(error)) throw error;
      this.offline = true;
      noteUnreachable();
      return request(this.source);
    }
  }

  /** The cards of these books in this order; books the library no longer has are left out. */
  lookup(ids: readonly string[]): Promise<CatalogBook[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.run((source) => lookupInOrder(source, ids));
  }

  /** Offline copies keep usable thumbnail URLs; the server's are relative. */
  thumbnail(path: string | null | undefined): string {
    if (!path) return '';
    return this.offline ? path : this.api.absolute(path);
  }
}

/** null: this device isn't connected to a library server. */
export async function openTierCatalog(timeoutSeconds: number): Promise<TierCatalog | null> {
  const connection = await getLibraryStore().getConnection();
  if (!connection) return null;
  const api = new LibraryApi(connection.serverUrl, connection.token, timeoutSeconds);
  const catalog = new TierCatalog(connection, api, startsOffline());
  if (!catalog.offline) {
    const first = await askServerFirst(connection.serverUrl, (signal) => api.me({ signal }));
    if (first.status === 'unreachable') catalog.offline = true;
  }
  return catalog;
}
