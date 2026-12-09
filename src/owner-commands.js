import { readFile, rename, writeFile } from 'node:fs/promises';

function normalize(text) {
  return text.normalize('NFD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function createCommandParser(botName) {
  const prefix = normalize(botName);
  return text => {
    if (!text || !prefix) return;
    const normalized = normalize(text);
    if (normalized !== prefix && !normalized.startsWith(`${prefix} `)) return;
    const action = normalized.slice(prefix.length).trim()
      .replace(/^(?:oi(?: |$)|(?:hay |vui long ))+/, '')
      .replace(/ (?:nhe|nha|di|giup to)$/, '');
    const timed = /^(?:tam dung|tam ngung)(?: hoat dong)? (\d+) phut$/.exec(action);
    if (timed) {
      const minutes = Number(timed[1]);
      if (!/-\s*\d/.test(text) && minutes >= 1 && minutes <= 10_080) return { type: 'pause', minutes };
      return { type: 'invalid-duration' };
    }
    if (/^(?:tam dung|tam ngung|dung)(?: hoat dong)?$|^de to tra loi$/.test(action)) return { type: 'pause' };
    if (/^(?:bat lai|tiep tuc)(?: hoat dong)?$/.test(action)) return { type: 'resume' };
    if (action === 'trang thai') return { type: 'status' };
    if (action === 'gioi thieu') return { type: 'introduce' };
    if (/^(?:tro giup|giup do|lenh)$/.test(action)) return { type: 'help' };
    return { type: 'unknown' };
  };
}

export async function openPauseStore(path) {
  let content;
  try {
    content = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    content = '{}';
  }
  const entries = JSON.parse(content);
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new Error('Tệp trạng thái tạm dừng không hợp lệ.');
  }
  const pauses = new Map();
  for (const [chat, until] of Object.entries(entries)) {
    if (until !== null && !Number.isSafeInteger(until)) throw new Error('Thời điểm tạm dừng không hợp lệ.');
    if (until === null || until > Date.now()) pauses.set(chat, until);
  }

  let writes = Promise.resolve();
  return {
    pauses,
    save() {
      const snapshot = JSON.stringify(Object.fromEntries(pauses));
      const next = writes.then(async () => {
        await writeFile(`${path}.tmp`, snapshot, { mode: 0o600 });
        await rename(`${path}.tmp`, path);
      });
      writes = next.catch(() => {});
      return next;
    },
    flush: () => writes,
  };
}
