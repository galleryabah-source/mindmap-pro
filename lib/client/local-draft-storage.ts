export type DraftStoragePort = Pick<Storage, "getItem" | "setItem">;

/**
 * Persist a draft synchronously and verify the exact payload can be read back.
 * A successful setItem call alone is not treated as a durable save signal.
 */
export function writeVerifiedDraft(
  storage: DraftStoragePort,
  key: string,
  payload: string,
): void {
  storage.setItem(key, payload);
  if (storage.getItem(key) !== payload) {
    throw new Error("Draft storage verification failed.");
  }
}

/**
 * Preserve the first recovery copy. Never overwrite an existing backup with
 * a later, potentially less useful or unrelated payload.
 */
export function preserveRecoveryCopy(
  storage: DraftStoragePort,
  recoveryKey: string,
  originalPayload: string,
): boolean {
  const existing = storage.getItem(recoveryKey);
  if (existing !== null) return existing === originalPayload;

  storage.setItem(recoveryKey, originalPayload);
  return storage.getItem(recoveryKey) === originalPayload;
}
