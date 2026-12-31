import { ApiError } from './http.js';

/** An object that a D1 row names is not in R2: another request replaced or deleted it, or it is lost. */
export const isStorageError = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === 'storage_error';

/** Reads that meet a new version this often in a row give up. */
const MAX_READS = 4;

/**
 * Reads the R2 objects of what `find` returns, as one consistent whole. A new version deletes the objects of
 * the one before, also of a row that was read a moment ago. Then the row is found again, with every check that
 * `find` makes, and `read` starts over with it. Data that is missing without a new version stays an error, and
 * so does everything else. `read` may run more than once, so it must not write.
 */
export async function readCurrent<S, T>(
  find: () => Promise<S>,
  versionOf: (subject: S) => string | null,
  read: (subject: S) => Promise<T>,
  /** Already found in this request. */
  found?: S,
): Promise<T> {
  let subject = found ?? (await find());
  for (let reads = 1; ; reads += 1) {
    try {
      return await read(subject);
    } catch (error) {
      if (!isStorageError(error) || reads === MAX_READS) throw error;
      const current = await find();
      if (versionOf(current) === versionOf(subject)) throw error;
      subject = current;
    }
  }
}
