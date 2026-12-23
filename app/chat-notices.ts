function writerThread(error: string): string | undefined {
  return /\bthread\s+(\S+)\s+already has (?:an active|a live local) writer\b/i.exec(error)?.[1];
}

export function duplicateSessionNotice(message: string, session: string): boolean {
  if (!message || !session) return false;
  if (message === session) return true;
  const noticeThread = writerThread(message);
  const sessionThread = writerThread(session);
  return !!noticeThread && noticeThread === sessionThread;
}

export async function readySendMode<T>(
  ready: Promise<unknown>, known: () => boolean, changing: () => boolean, mode: () => T,
): Promise<T | undefined> {
  await ready;
  return known() && !changing() ? mode() : undefined;
}
