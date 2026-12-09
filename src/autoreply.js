import { setTimeout as wait } from 'node:timers/promises';
import { isRealMessage, normalizeMessageContent, proto } from 'baileys';
import { readGeminiConfig } from './gemini.js';
import { createCommandParser } from './owner-commands.js';

const MAX_MESSAGE_AGE_MS = 2 * 60_000;
const PHONE_JID = /^(\d+)@s\.whatsapp\.net$/;
const PRIVATE_JID = /^\d+@(s\.whatsapp\.net|lid)$/;
const HISTORY_TTL_MS = 30 * 60_000;
const HISTORY_TURNS = 8;
const GEMINI_INPUT_LIMIT = 4000;
const DEFAULT_READ_WAIT_SECONDS = 15;
const READ_STATUS = proto.WebMessageInfo.Status.READ;

export function readConfig(env) {
  const reply = (env.FIXED_GEMINI_REPLY_TEXT ?? env.REPLY_TEXT ?? 'Mình đang bận một chút, mình sẽ trả lời bạn sớm nhé!').trim();
  const mode = ((env.BOT_REPLY_MODE ?? env.REPLY_MODE) || 'fixed').trim();
  const yieldOnRead = (env.FIXED_GEMINI_YIELD_ON_READ ?? env.REPLY_YIELD_ON_READ ?? 'true').trim().toLowerCase();
  const readWaitSeconds = Number((env.FIXED_GEMINI_READ_WAIT_SECONDS ?? env.REPLY_READ_WAIT_SECONDS) || DEFAULT_READ_WAIT_SECONDS);
  const botName = (env.BOT_NAME ?? 'Fi').trim();
  const commandReply = (env.BOT_COMMAND_REPLY_IN_CHAT ?? 'false').trim().toLowerCase();
  const numbers = (env.FIXED_GEMINI_ONLY_NUMBERS ?? env.REPLY_ONLY_NUMBERS ?? '').split(',')
    .map(number => number.trim().replace(/^\+/, '')).filter(Boolean);

  if (!reply) throw new Error('FIXED_GEMINI_REPLY_TEXT cần có nội dung.');
  if (mode !== 'fixed' && mode !== 'gemini') throw new Error('BOT_REPLY_MODE phải là fixed hoặc gemini.');
  if (yieldOnRead !== 'true' && yieldOnRead !== 'false') {
    throw new Error('FIXED_GEMINI_YIELD_ON_READ phải là true hoặc false.');
  }
  if (!/[\p{L}\p{N}]/u.test(botName) || /[\r\n]/.test(botName)) {
    throw new Error('BOT_NAME cần có tên gọi trên một dòng.');
  }
  if (commandReply !== 'true' && commandReply !== 'false') {
    throw new Error('BOT_COMMAND_REPLY_IN_CHAT phải là true hoặc false.');
  }
  // Node timers accept delays up to 2,147,483,647 milliseconds.
  if (!Number.isInteger(readWaitSeconds) || readWaitSeconds < 1 || readWaitSeconds > 2_147_483) {
    throw new Error('FIXED_GEMINI_READ_WAIT_SECONDS phải là số nguyên từ 1 đến 2147483.');
  }
  if (numbers.some(number => !/^[1-9]\d{6,14}$/.test(number))) {
    throw new Error('FIXED_GEMINI_ONLY_NUMBERS cần dùng số quốc tế, ví dụ 84912345678.');
  }

  let cooldownMs;
  let gemini;
  if (mode === 'gemini') {
    const seconds = Number(env.GEMINI_COOLDOWN_SECONDS || 10);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
      throw new Error('GEMINI_COOLDOWN_SECONDS phải là số nguyên từ 1 đến 3600.');
    }
    cooldownMs = seconds * 1000;
    gemini = { ...readGeminiConfig(env), botName };
  } else {
    const minutes = Number(env.FIXED_COOLDOWN_MINUTES || env.REPLY_COOLDOWN_MINUTES || 60);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
      throw new Error('FIXED_COOLDOWN_MINUTES phải là số nguyên từ 1 đến 10080.');
    }
    cooldownMs = minutes * 60_000;
  }
  return {
    reply, cooldownMs, allowedNumbers: new Set(numbers), gemini, yieldOnRead: yieldOnRead === 'true',
    botName, commandReplyInChat: commandReply === 'true', readWaitSeconds,
  };
}

export function createAutoReply({
  reply, cooldownMs, allowedNumbers, generateReply, yieldOnRead, botName = 'Fi', commandReplyInChat,
  readWaitSeconds = DEFAULT_READ_WAIT_SECONDS,
  pauses = new Map(), savePauses = async () => {},
  onGenerateError = () => {}, onDecision = () => {}, onProcessingError = () => {},
  now = Date.now, pause = wait,
}) {
  const seen = new Map();
  const cooldowns = new Map();
  const conversations = new Map();
  const inFlight = new Map();
  const pending = new Map();
  const reads = new Map();
  const ownerReplies = new Map();
  const commandTimes = new Map();
  const parseCommand = createCommandParser(botName);
  const readWaitMs = readWaitSeconds * 1000;

  async function identifyContact({ remoteJid, remoteJidAlt }, getPhoneJid, requireAllowed = true) {
    const number = PHONE_JID.exec(remoteJid)?.[1]
      ?? PHONE_JID.exec(remoteJidAlt)?.[1]
      ?? PHONE_JID.exec(await getPhoneJid(remoteJid))?.[1];
    if (requireAllowed && allowedNumbers.size && !allowedNumbers.has(number)) return;
    return number ?? remoteJid;
  }

  function rememberRead(messageId, at) {
    for (const [key, time] of reads) if (time < at - MAX_MESSAGE_AGE_MS - readWaitMs) reads.delete(key);
    if (!reads.has(messageId)) reads.set(messageId, at);
  }

  async function recordReadUpdates(updates, { getPhoneJid, isConnected }) {
    if (!yieldOnRead || !isConnected()) return;
    const at = now();
    await Promise.all(updates.map(async ({ key, update }) => {
      if (!key.id || key.fromMe !== false || !PRIVATE_JID.test(key.remoteJid) || update.status !== READ_STATUS) return;
      const contact = await identifyContact(key, getPhoneJid);
      if (contact && isConnected()) rememberRead(`${contact}:${key.id}`, at);
    }));
  }

  async function respond(contact, turn, { deliver, isConnected }) {
    if (!isConnected()) return onDecision(contact, 'mất kết nối');
    if (isPaused(contact)) return onDecision(contact, 'bỏ qua vì chat đang tạm dừng');
    if ((cooldowns.get(contact) ?? 0) > now()) return onDecision(contact, 'đang trong thời gian nghỉ');
    if (inFlight.has(contact)) return onDecision(contact, 'đang soạn phản hồi khác');

    const { jid, text } = turn;
    // Reserve before awaiting delivery. A send error can occur after acceptance.
    cooldowns.set(contact, now() + cooldownMs);

    inFlight.set(contact, turn);
    try {
      const input = text?.trim().slice(0, GEMINI_INPUT_LIMIT);
      const chat = conversations.get(contact);
      const history = chat?.expires > now() ? chat.turns : [];
      let answer;
      if (generateReply) {
        onDecision(contact, 'đang soạn phản hồi');
        try {
          answer = await generateReply(input, history);
        } catch (error) {
          if (!turn.cancelled) onGenerateError(error);
        }
      }
      if (turn.cancelled) return;
      if (isPaused(contact)) return onDecision(contact, 'bỏ qua vì chat đang tạm dừng');
      if (!isConnected()) return onDecision(contact, 'mất kết nối trước khi gửi');
      turn.sending = true;
      const delivered = await deliver(jid, answer ?? reply);
      onDecision(contact, delivered === false ? 'gửi lỗi' : delivered === 'preview' ? 'đã xem trước phản hồi' : 'đã gửi');
      if (answer && delivered !== false) {
        const turns = [...history,
          { role: 'user', parts: [{ text: input }] },
          { role: 'model', parts: [{ text: answer }] },
        ].slice(-HISTORY_TURNS);
        conversations.set(contact, { turns, expires: now() + HISTORY_TTL_MS });
      }
    } finally {
      if (inFlight.get(contact) === turn) inFlight.delete(contact);
    }
  }

  function cancelReply(contact, timestamp, reason) {
    const slot = pending.get(contact);
    const turn = inFlight.get(contact);
    if (slot && timestamp >= slot.latest.timestamp) {
      pending.delete(contact);
      slot.waitController.abort();
      onDecision(contact, reason);
    }
    if (turn && !turn.sending && timestamp >= turn.timestamp) {
      turn.cancelled = true;
      inFlight.delete(contact);
      cooldowns.delete(contact);
      onDecision(contact, reason);
    }
  }

  function isPaused(contact) {
    const until = pauses.get(contact);
    if (until === null || until > now()) return true;
    if (until !== undefined) pauses.delete(contact);
    return false;
  }

  async function handleOwnerCommand(command, contact, jid, timestamp, client) {
    const changesPause = command.type === 'pause' || command.type === 'resume';
    let result;
    if (changesPause && timestamp < (commandTimes.get(contact) ?? -Infinity)) {
      result = 'Bỏ qua lệnh cũ vì đã nhận lệnh mới hơn.';
    } else if (changesPause) {
      commandTimes.set(contact, timestamp);
      if (command.type === 'pause') {
        pauses.set(contact, command.minutes ? now() + command.minutes * 60_000 : null);
        cancelReply(contact, Infinity, 'đã hủy lượt vì nhận lệnh tạm dừng');
        result = command.minutes
          ? `Đã tạm dừng trả lời chat này trong ${command.minutes} phút.`
          : 'Đã tạm dừng trả lời chat này.';
      } else {
        pauses.delete(contact);
        result = 'Đã bật lại trả lời cho tin nhắn mới trong chat này.';
      }
      try {
        await savePauses();
      } catch {
        result += ' Trạng thái chưa lưu được qua lần khởi động lại.';
      }
    } else if (command.type === 'status') {
      const paused = isPaused(contact);
      const until = pauses.get(contact);
      result = 'Tự động trả lời đang bật cho chat này.';
      if (paused) {
        result = until === null ? 'Chat này đang tạm dừng.'
          : `Chat này đang tạm dừng, còn khoảng ${Math.ceil((until - now()) / 60_000)} phút.`;
      }
    } else if (command.type === 'introduce') {
      result = `Chào bạn, mình là ${botName}, trợ lý nhỏ của cậu chủ. Rất vui được gặp bạn ạ!`;
    } else if (command.type === 'help') {
      result = ['tạm dừng', 'tạm dừng 30 phút', 'bật lại', 'trạng thái', 'giới thiệu', 'trợ giúp']
        .map(action => `${botName} ơi, ${action}`).join('\n');
    } else if (command.type === 'invalid-duration') {
      result = 'Thời gian tạm dừng cần từ 1 đến 10.080 phút.';
    } else {
      result = `Chưa nhận ra lệnh. Gõ “${botName} ơi, trợ giúp” để xem danh sách.`;
    }
    onDecision(contact, result.replaceAll('\n', ' | '));
    if (commandReplyInChat && client.isConnected()) {
      if (await client.deliver(jid, result, { command: true }) === false) {
        onDecision(contact, 'gửi xác nhận lệnh lỗi');
      }
    }
  }

  async function waitForRead(contact, slot, client) {
    const { signal } = slot.waitController;
    try {
      while (!signal.aborted && now() < slot.latest.deadline && client.isConnected()) {
        await pause(slot.latest.deadline - now(), undefined, { ref: false, signal });
      }
    } catch (error) {
      if (!signal.aborted || error.name !== 'AbortError') throw error;
    } finally {
      if (pending.get(contact) === slot) pending.delete(contact);
    }
    if (signal.aborted || !slot.replyTo) return;
    if (!client.isConnected()) return onDecision(contact, 'mất kết nối trong lúc chờ');
    const { messageId, timestamp, receivedAt, deadline } = slot.latest;
    const readAt = reads.get(messageId);
    if (readAt >= Math.min(timestamp, receivedAt) && readAt <= deadline) {
      onDecision(contact, 'Bot đã nhường vì tin mới nhất được đánh dấu đã xem');
      return;
    }
    onDecision(contact, 'hết thời gian chờ đã xem');
    await respond(contact, { ...slot.replyTo, timestamp }, client);
  }

  async function handleMessages(event, client) {
    if (event.requestId || (event.type !== 'notify' && event.type !== 'append')) return;
    const receivedAt = now();
    const processing = [];

    for (const message of event.messages) {
      const { id, remoteJid, remoteJidAlt, fromMe } = message.key;
      if (!id || !PRIVATE_JID.test(remoteJid)) continue;
      if (fromMe ? client.isBotMessage?.(id) || !isRealMessage(message) : event.type !== 'notify') continue;

      const content = normalizeMessageContent(message.message);
      const text = content?.conversation ?? content?.extendedTextMessage?.text;
      if (!content) continue;

      const timestamp = Number(message.messageTimestamp) * 1000;
      const age = receivedAt - timestamp;
      const command = fromMe ? parseCommand(text) : undefined;
      const contact = await identifyContact({ remoteJid, remoteJidAlt }, client.getPhoneJid, !command);
      if (!contact) continue;
      if (!client.isConnected()) break;
      if (!Number.isFinite(age) || age > MAX_MESSAGE_AGE_MS || age < -60_000) {
        if (!fromMe) onDecision(contact, 'bỏ qua tin cũ hoặc sai thời gian');
        continue;
      }

      const time = now();
      for (const [key, expires] of seen) if (expires <= time) seen.delete(key);
      for (const [key, expires] of cooldowns) if (expires <= time) cooldowns.delete(key);
      for (const [key, chat] of conversations) if (chat.expires <= time) conversations.delete(key);
      for (const [key, at] of ownerReplies) if (at < time - MAX_MESSAGE_AGE_MS) ownerReplies.delete(key);
      for (const [key, at] of commandTimes) if (at < time - MAX_MESSAGE_AGE_MS) commandTimes.delete(key);

      const messageId = `${contact}:${id}`;
      const seenId = `${messageId}:${Boolean(fromMe)}`;
      if (seen.has(seenId)) {
        if (!fromMe) onDecision(contact, 'bỏ qua tin trùng');
        continue;
      }
      seen.set(seenId, timestamp + MAX_MESSAGE_AGE_MS + 1);
      if (fromMe) {
        if (command) {
          processing.push(handleOwnerCommand(command, contact, remoteJid, timestamp, client).catch(onProcessingError));
        } else {
          if (timestamp > (ownerReplies.get(contact) ?? -Infinity)) ownerReplies.set(contact, timestamp);
          cancelReply(contact, timestamp, 'Bot đã nhường vì chủ tài khoản đã trả lời');
        }
        continue;
      }
      if (isPaused(contact) || timestamp < (commandTimes.get(contact) ?? -Infinity)) {
        onDecision(contact, 'bỏ qua vì chat đang hoặc đã được tạm dừng');
        continue;
      }
      if ((ownerReplies.get(contact) ?? -Infinity) > timestamp) {
        onDecision(contact, 'Bot đã nhường vì chủ tài khoản đã trả lời');
        continue;
      }
      if (!yieldOnRead) {
        if (text?.trim()) {
          processing.push(respond(contact, { jid: remoteJid, text, timestamp }, client).catch(onProcessingError));
        } else {
          onDecision(contact, 'bỏ qua tin không có văn bản');
        }
        continue;
      }

      // Baileys can merge a read update into the incoming message before it emits the batch.
      if (message.status === READ_STATUS) rememberRead(messageId, receivedAt);
      const latest = { messageId, timestamp, receivedAt, deadline: receivedAt + readWaitMs };
      const replyTo = text?.trim() ? { jid: remoteJid, text, timestamp } : undefined;
      const slot = pending.get(contact);
      if (slot?.client === client) {
        if (timestamp >= slot.latest.timestamp) slot.latest = latest;
        if (replyTo && (!slot.replyTo || timestamp >= slot.replyTo.timestamp)) slot.replyTo = replyTo;
      } else if (!replyTo) {
        onDecision(contact, 'bỏ qua tin không có văn bản');
      } else if (cooldowns.has(contact)) {
        onDecision(contact, 'đang trong thời gian nghỉ');
      } else if (inFlight.has(contact)) {
        onDecision(contact, 'đang soạn phản hồi khác');
      } else {
        const next = { latest, replyTo, client, waitController: new AbortController() };
        pending.set(contact, next);
        onDecision(contact, `đang chờ ${readWaitSeconds} giây`);
        void waitForRead(contact, next, client).catch(onProcessingError);
      }
    }
    await Promise.all(processing);
  }

  handleMessages.recordReadUpdates = recordReadUpdates;
  return handleMessages;
}
