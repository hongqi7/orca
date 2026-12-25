const STREAM_DATA_BATCH_INTERVAL_MS = Number(process.env.ORCA_LAB_BATCH_MS ?? 2)
export const armFlush = (run: () => void): ReturnType<typeof setTimeout> =>
  STREAM_DATA_BATCH_INTERVAL_MS < 0
    ? (setImmediate(run) as unknown as ReturnType<typeof setTimeout>)
    : setTimeout(run, STREAM_DATA_BATCH_INTERVAL_MS)
