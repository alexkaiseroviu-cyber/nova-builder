export interface SseFrame {
  event?: string;
  data: string;
}

export async function* readSseFrames(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";

      for (const rawFrame of parts) {
        const lines = rawFrame.split(/\r?\n/);
        let eventName: string | undefined;
        const dataLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length > 0) {
          yield { event: eventName, data: dataLines.join("\n") };
        }
      }
    }

    const tail = buffer.trim();
    if (tail && !signal?.aborted) {
      const lines = tail.split(/\r?\n/);
      let eventName: string | undefined;
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length > 0) {
        yield { event: eventName, data: dataLines.join("\n") };
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore reader cancel errors on closed streams
    }
  }
}

export async function* readNdjsonLines(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) yield trimmed;
      }
    }

    const tail = buffer.trim();
    if (tail && !signal?.aborted) {
      yield tail;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore reader cancel errors on closed streams
    }
  }
}
